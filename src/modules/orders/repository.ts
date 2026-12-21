import type { PoolClient } from 'pg';
import type { Database } from '../../platform/db.js';
import type { OrderStatus, PaymentStatus } from './domain/state-machine.js';

export interface OrderRow {
  id: string;
  customer_id: string;
  restaurant_id: string;
  rider_id: string | null;
  status: OrderStatus;
  payment_status: PaymentStatus;
  total: string;
  items: Array<{ name: string; qty: number; price: number }>;
  drop_lat: number | null;
  drop_lng: number | null;
  created_at: Date;
  ready_at: Date | null;
}

export class OrdersRepository {
  constructor(private readonly db: Database) {}

  async restaurantExists(client: PoolClient, restaurantId: string): Promise<boolean> {
    const res = await client.query<{ id: string }>(
      'SELECT id FROM restaurants WHERE id = $1',
      [restaurantId]
    );
    return (res.rowCount ?? 0) > 0;
  }

  async claimIdempotencyKey(
    client: PoolClient,
    customerId: string,
    key: string,
    requestHash: string
  ): Promise<{ claimed: boolean }> {
    const res = await client.query(
      `INSERT INTO idempotency_keys (customer_id, key, request_hash)
       VALUES ($1, $2, $3)
       ON CONFLICT (customer_id, key) DO NOTHING`,
      [customerId, key, requestHash]
    );
    return { claimed: (res.rowCount ?? 0) > 0 };
  }

  async getIdempotencyKey(
    client: PoolClient,
    customerId: string,
    key: string
  ): Promise<{
    request_hash: string;
    status_code: number | null;
    response: unknown;
  } | null> {
    const res = await client.query<{
      request_hash: string;
      status_code: number | null;
      response: unknown;
    }>(
      `SELECT request_hash, status_code, response
       FROM idempotency_keys
       WHERE customer_id = $1 AND key = $2`,
      [customerId, key]
    );
    return res.rows[0] ?? null;
  }

  async completeIdempotencyKey(
    client: PoolClient,
    customerId: string,
    key: string,
    orderId: string,
    statusCode: number,
    response: unknown
  ): Promise<void> {
    await client.query(
      `UPDATE idempotency_keys
       SET order_id = $3, status_code = $4, response = $5::jsonb
       WHERE customer_id = $1 AND key = $2`,
      [customerId, key, orderId, statusCode, JSON.stringify(response)]
    );
  }

  async insertOrder(
    client: PoolClient,
    params: {
      id: string;
      customerId: string;
      restaurantId: string;
      total: number;
      items: Array<{ name: string; qty: number; price: number }>;
      dropLat: number | null;
      dropLng: number | null;
    }
  ): Promise<OrderRow> {
    const res = await client.query<OrderRow>(
      `INSERT INTO orders (id, customer_id, restaurant_id, status, payment_status, total, items, drop_lat, drop_lng)
       VALUES ($1, $2, $3, 'PLACED', 'PENDING', $4, $5::jsonb, $6, $7)
       RETURNING *`,
      [
        params.id,
        params.customerId,
        params.restaurantId,
        params.total,
        JSON.stringify(params.items),
        params.dropLat,
        params.dropLng,
      ]
    );
    return res.rows[0]!;
  }

  async insertOrderEvent(
    client: PoolClient,
    orderId: string,
    type: string,
    data: Record<string, unknown>
  ): Promise<number> {
    const res = await client.query<{ id: string }>(
      `INSERT INTO order_events (order_id, type, data)
       VALUES ($1, $2, $3::jsonb)
       RETURNING id`,
      [orderId, type, JSON.stringify(data)]
    );
    return Number(res.rows[0]!.id);
  }

  async findById(orderId: string): Promise<OrderRow | null> {
    const res = await this.db.query<OrderRow>(
      'SELECT * FROM orders WHERE id = $1',
      [orderId]
    );
    return res.rows[0] ?? null;
  }

  async findByIdForUpdate(
    client: PoolClient,
    orderId: string
  ): Promise<OrderRow | null> {
    const res = await client.query<OrderRow>(
      'SELECT * FROM orders WHERE id = $1 FOR UPDATE',
      [orderId]
    );
    return res.rows[0] ?? null;
  }

  async updateOrderStatus(
    client: PoolClient,
    params: {
      orderId: string;
      status: OrderStatus;
      paymentStatus: PaymentStatus;
      setReadyAt: boolean;
    }
  ): Promise<OrderRow> {
    const res = await client.query<OrderRow>(
      `UPDATE orders
       SET status = $2,
           payment_status = $3,
           ready_at = CASE WHEN $4 THEN COALESCE(ready_at, now()) ELSE ready_at END
       WHERE id = $1
       RETURNING *`,
      [params.orderId, params.status, params.paymentStatus, params.setReadyAt]
    );
    return res.rows[0]!;
  }

  async cancelActiveOfferAndReleaseSlot(
    client: PoolClient,
    orderId: string
  ): Promise<string | null> {
    const offerRes = await client.query<{ rider_id: string }>(
      `UPDATE offers
       SET status = 'CANCELLED'
       WHERE order_id = $1 AND status IN ('PENDING', 'ACCEPTED')
       RETURNING rider_id`,
      [orderId]
    );
    const riderId = offerRes.rows[0]?.rider_id ?? null;
    if (riderId) {
      await client.query(
        'UPDATE riders SET load = load - 1 WHERE id = $1 AND load > 0',
        [riderId]
      );
    }
    return riderId;
  }

  async releaseRiderSlotOnDelivery(
    client: PoolClient,
    riderId: string
  ): Promise<void> {
    await client.query(
      'UPDATE riders SET load = load - 1 WHERE id = $1 AND load > 0',
      [riderId]
    );
  }
}
