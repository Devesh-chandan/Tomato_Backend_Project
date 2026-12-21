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
}
