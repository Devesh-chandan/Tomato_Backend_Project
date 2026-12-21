import type { AuthUser } from '../../platform/auth.js';
import type { Database } from '../../platform/db.js';
import { AppError } from '../../platform/errors.js';
import type { LocationsService } from '../locations/service.js';
import { computeEta } from './domain/eta.js';
import { TrackingRepository, type TrackedOrderRow } from './repository.js';

export class TrackingService {
  private readonly repo: TrackingRepository;

  constructor(
    db: Database,
    private readonly locations: LocationsService
  ) {
    this.repo = new TrackingRepository(db);
  }

  async authorizeAndGetOrder(
    orderId: string,
    actor: AuthUser
  ): Promise<TrackedOrderRow> {
    const order = await this.repo.getTrackedOrder(orderId);
    if (!order) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
    }

    const isAllowed =
      actor.role === 'admin' ||
      (actor.role === 'customer' && order.customer_id === actor.id) ||
      (actor.role === 'restaurant' && order.restaurant_id === actor.id) ||
      (actor.role === 'rider' && order.rider_id === actor.id);

    if (!isAllowed) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'You do not have permission to track this order'
      );
    }

    return order;
  }

  async buildSnapshot(order: TrackedOrderRow) {
    const riderPos = order.rider_id
      ? await this.locations.getRiderPosition(order.rider_id)
      : null;

    const eta = computeEta({
      status: order.status,
      createdAt: order.created_at,
      restaurant: {
        lat: order.rest_lat,
        lng: order.rest_lng,
        prepSeconds: order.prep_seconds,
      },
      drop:
        order.drop_lat !== null && order.drop_lng !== null
          ? { lat: order.drop_lat, lng: order.drop_lng }
          : null,
      rider: riderPos
        ? {
            lat: riderPos.lat,
            lng: riderPos.lng,
            speedMps: riderPos.speedMps,
          }
        : null,
    });

    return {
      order_id: order.id,
      status: order.status,
      rider_id: order.rider_id,
      rider_location: riderPos
        ? {
            lat: riderPos.lat,
            lng: riderPos.lng,
            speed_mps: riderPos.speedMps,
            updated_at: new Date(riderPos.updatedAtMs).toISOString(),
          }
        : null,
      eta,
    };
  }

  async getEventsAfter(orderId: string, afterEventId: number) {
    return this.repo.getEventsAfter(orderId, afterEventId);
  }
}
