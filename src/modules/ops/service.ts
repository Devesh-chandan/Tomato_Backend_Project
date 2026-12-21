import type { Database } from '../../platform/db.js';
import type { LocationsService } from '../locations/service.js';
import type { OrderStatus, PaymentStatus } from '../orders/domain/state-machine.js';
import { classifyDelayReason } from '../support/domain/classifier.js';
import { OpsRepository } from './repository.js';

export class OpsService {
  private readonly repo: OpsRepository;

  constructor(
    db: Database,
    private readonly locations?: LocationsService
  ) {
    this.repo = new OpsRepository(db);
  }

  async getInvariants() {
    const [
      doubleAssigned,
      overCapacity,
      loadMismatch,
      stuckReady,
    ] = await Promise.all([
      this.repo.countDoubleAssignedOrders(),
      this.repo.countOverCapacityRiders(),
      this.repo.countLoadMismatchRiders(),
      this.repo.countStuckReadyOrders(),
    ]);

    return {
      double_assigned_orders: doubleAssigned,
      over_capacity_riders: overCapacity,
      load_mismatch_riders: loadMismatch,
      stuck_ready_orders: stuckReady,
      total_violations:
        doubleAssigned + overCapacity + loadMismatch + stuckReady,
    };
  }

  async getOrderTimeline(orderId: string) {
    const rows = await this.repo.getOrderTimeline(orderId);
    return {
      order_id: orderId,
      events: rows.map((r) => ({
        id: Number(r.id),
        type: r.type,
        data: r.data,
        created_at: r.created_at.toISOString(),
      })),
    };
  }

  async getDelays() {
    const rows = await this.repo.getActiveOrdersForDelayClassification();
    const delays = await Promise.all(
      rows.map(async (r) => {
        const riderOnline =
          r.rider_id && this.locations
            ? await this.locations.isRiderFresh(r.rider_id)
            : false;
        const reason = classifyDelayReason({
          status: r.status as OrderStatus,
          paymentStatus: r.payment_status as PaymentStatus,
          createdAt: r.created_at,
          readyAt: r.ready_at,
          prepSeconds: r.prep_seconds,
          riderId: r.rider_id,
          riderOnline,
          expiredOfferCount: Number(r.expired_offers),
          noRiderCount: Number(r.no_rider_events),
        });
        return {
          order_id: r.id,
          status: r.status,
          delay_reason: reason,
        };
      })
    );
    return {
      delays: delays.filter((d) => d.delay_reason !== 'NOT_LATE'),
    };
  }

  async getOverview() {
    const [snapshot, invariants] = await Promise.all([
      this.repo.getOverviewSnapshot(),
      this.getInvariants(),
    ]);

    const ridersWithPos = await Promise.all(
      snapshot.riders.map(async (r) => {
        const pos = this.locations
          ? await this.locations.getRiderPosition(r.id)
          : null;
        const online = this.locations
          ? await this.locations.isRiderFresh(r.id)
          : false;
        return {
          id: r.id,
          email: r.email,
          capacity: r.capacity,
          load: r.load,
          online,
          lat: pos?.lat ?? null,
          lng: pos?.lng ?? null,
          speed_mps: pos?.speedMps ?? null,
          updated_at: pos ? new Date(pos.updatedAtMs).toISOString() : null,
        };
      })
    );

    return {
      invariants,
      orders: snapshot.orders.map((o) => ({
        id: o.id,
        customer_id: o.customer_id,
        restaurant_id: o.restaurant_id,
        rider_id: o.rider_id,
        status: o.status,
        payment_status: o.payment_status,
        total: Number(o.total),
        drop_lat: o.drop_lat,
        drop_lng: o.drop_lng,
        rest_lat: o.rest_lat,
        rest_lng: o.rest_lng,
        created_at: o.created_at.toISOString(),
        ready_at: o.ready_at ? o.ready_at.toISOString() : null,
      })),
      riders: ridersWithPos,
      restaurants: snapshot.restaurants,
      webhooks: snapshot.webhooks.map((w) => ({
        event_id: w.event_id,
        received_at: w.received_at.toISOString(),
      })),
    };
  }
}
