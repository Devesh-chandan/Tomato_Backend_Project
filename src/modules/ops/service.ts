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
}
