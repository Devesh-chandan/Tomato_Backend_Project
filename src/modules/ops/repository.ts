import type { Database } from '../../platform/db.js';

export class OpsRepository {
  constructor(private readonly db: Database) {}

  async countDoubleAssignedOrders(): Promise<number> {
    const res = await this.db.query<{ count: string }>(`
      SELECT count(*) FROM (
        SELECT order_id FROM offers WHERE status = 'PENDING' GROUP BY order_id HAVING count(*) > 1
        UNION ALL
        SELECT order_id FROM offers WHERE status = 'ACCEPTED' GROUP BY order_id HAVING count(*) > 1
      ) t
    `);
    return Number(res.rows[0]!.count);
  }

  async countOverCapacityRiders(): Promise<number> {
    const res = await this.db.query<{ count: string }>(
      'SELECT count(*) FROM riders WHERE load > capacity OR load < 0'
    );
    return Number(res.rows[0]!.count);
  }

  async countLoadMismatchRiders(): Promise<number> {
    const res = await this.db.query<{ count: string }>(`
      SELECT count(*) FROM riders r
      WHERE r.load <> (
        (SELECT count(*) FROM offers f WHERE f.rider_id = r.id AND f.status = 'PENDING')
        +
        (SELECT count(*) FROM orders o WHERE o.rider_id = r.id AND o.status IN ('READY', 'PICKED_UP'))
      )
    `);
    return Number(res.rows[0]!.count);
  }

  async countStuckReadyOrders(): Promise<number> {
    const res = await this.db.query<{ count: string }>(`
      SELECT count(*) FROM orders o
      WHERE o.status = 'READY'
        AND o.rider_id IS NULL
        AND o.ready_at < clock_timestamp() - interval '15 seconds'
        AND NOT EXISTS (
          SELECT 1 FROM offers f WHERE f.order_id = o.id AND f.status = 'PENDING'
        )
        AND EXISTS (
          SELECT 1 FROM riders r WHERE r.load < r.capacity
        )
    `);
    return Number(res.rows[0]!.count);
  }

  async getOrderTimeline(orderId: string): Promise<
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
       WHERE order_id = $1
       ORDER BY id ASC`,
      [orderId]
    );
    return res.rows;
  }

  async getActiveOrdersForDelayClassification(): Promise<
    Array<{
      id: string;
      status: string;
      payment_status: string;
      created_at: Date;
      ready_at: Date | null;
      prep_seconds: number;
      rider_id: string | null;
      expired_offers: string;
      no_rider_events: string;
    }>
  > {
    const res = await this.db.query<{
      id: string;
      status: string;
      payment_status: string;
      created_at: Date;
      ready_at: Date | null;
      prep_seconds: number;
      rider_id: string | null;
      expired_offers: string;
      no_rider_events: string;
    }>(`
      SELECT o.id, o.status, o.payment_status, o.created_at, o.ready_at,
             r.prep_seconds, o.rider_id,
             (SELECT count(*) FROM offers f WHERE f.order_id = o.id AND f.status = 'EXPIRED') AS expired_offers,
             (SELECT count(*) FROM order_events e WHERE e.order_id = o.id AND e.type = 'NO_RIDER') AS no_rider_events
      FROM orders o
      JOIN restaurants r ON r.id = o.restaurant_id
      WHERE o.status NOT IN ('DELIVERED', 'CANCELLED')
      ORDER BY o.created_at ASC
      LIMIT 200
    `);
    return res.rows;
  }

  async getOverviewSnapshot() {
    const [ordersRes, ridersRes, restaurantsRes, webhooksRes] = await Promise.all([
      this.db.query<{
        id: string;
        customer_id: string;
        restaurant_id: string;
        rider_id: string | null;
        status: string;
        payment_status: string;
        total: string;
        drop_lat: number | null;
        drop_lng: number | null;
        created_at: Date;
        ready_at: Date | null;
        rest_lat: number;
        rest_lng: number;
      }>(`
        SELECT o.id, o.customer_id, o.restaurant_id, o.rider_id, o.status,
               o.payment_status, o.total, o.drop_lat, o.drop_lng, o.created_at, o.ready_at,
               r.lat AS rest_lat, r.lng AS rest_lng
        FROM orders o
        JOIN restaurants r ON r.id = o.restaurant_id
        ORDER BY o.created_at DESC
        LIMIT 100
      `),
      this.db.query<{
        id: string;
        capacity: number;
        load: number;
        email: string;
      }>(`
        SELECT r.id, r.capacity, r.load, u.email
        FROM riders r
        JOIN users u ON u.id = r.id
        ORDER BY r.load DESC, r.id ASC
        LIMIT 100
      `),
      this.db.query<{
        id: string;
        lat: number;
        lng: number;
        prep_seconds: number;
      }>('SELECT id, lat, lng, prep_seconds FROM restaurants LIMIT 50'),
      this.db.query<{
        event_id: string;
        received_at: Date;
      }>('SELECT event_id, received_at FROM webhook_events ORDER BY received_at DESC LIMIT 50'),
    ]);

    return {
      orders: ordersRes.rows,
      riders: ridersRes.rows,
      restaurants: restaurantsRes.rows,
      webhooks: webhooksRes.rows,
    };
  }
}
