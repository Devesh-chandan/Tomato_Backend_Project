import type { Database } from '../../platform/db.js';
import type { OrderStatus } from '../orders/domain/state-machine.js';

export interface TrackedOrderRow {
  id: string;
  customer_id: string;
  restaurant_id: string;
  rider_id: string | null;
  status: OrderStatus;
  drop_lat: number | null;
  drop_lng: number | null;
  created_at: Date;
  rest_lat: number;
  rest_lng: number;
  prep_seconds: number;
}

export class TrackingRepository {
  constructor(private readonly db: Database) {}

  async getTrackedOrder(orderId: string): Promise<TrackedOrderRow | null> {
    const res = await this.db.query<TrackedOrderRow>(
      `SELECT o.id, o.customer_id, o.restaurant_id, o.rider_id, o.status,
              o.drop_lat, o.drop_lng, o.created_at,
              r.lat AS rest_lat, r.lng AS rest_lng, r.prep_seconds
       FROM orders o
       JOIN restaurants r ON r.id = o.restaurant_id
       WHERE o.id = $1`,
      [orderId]
    );
    return res.rows[0] ?? null;
  }

  async getEventsAfter(
    orderId: string,
    afterEventId: number
  ): Promise<
    Array<{
      id: string;
      type: string;
      data: Record<string, unknown>;
      created_at: Date;
    }>
  > {
    const res = await this.db.query<{
      id: string;
      type: string;
      data: Record<string, unknown>;
      created_at: Date;
    }>(
      `SELECT id, type, data, created_at
       FROM order_events
       WHERE order_id = $1 AND id > $2
       ORDER BY id ASC`,
      [orderId, afterEventId]
    );
    return res.rows;
  }
}
