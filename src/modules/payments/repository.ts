import type { PoolClient } from 'pg';
import type { Database } from '../../platform/db.js';
import type { OrderStatus, PaymentStatus } from '../orders/domain/state-machine.js';

export class PaymentsRepository {
  constructor(private readonly db: Database) {}

  async claimWebhookEvent(client: PoolClient, eventId: string): Promise<boolean> {
    const res = await client.query(
      `INSERT INTO webhook_events (event_id)
       VALUES ($1)
       ON CONFLICT (event_id) DO NOTHING`,
      [eventId]
    );
    return (res.rowCount ?? 0) > 0;
  }

  async findOrderForUpdate(
    client: PoolClient,
    orderId: string
  ): Promise<{
    id: string;
    customer_id: string;
    status: OrderStatus;
    payment_status: PaymentStatus;
    total: string;
  } | null> {
    const res = await client.query<{
      id: string;
      customer_id: string;
      status: OrderStatus;
      payment_status: PaymentStatus;
      total: string;
    }>(
      'SELECT id, customer_id, status, payment_status, total FROM orders WHERE id = $1 FOR UPDATE',
      [orderId]
    );
    return res.rows[0] ?? null;
  }

  async findOrderOwner(orderId: string): Promise<{
    id: string;
    customer_id: string;
    total: string;
  } | null> {
    const res = await this.db.query<{
      id: string;
      customer_id: string;
      total: string;
    }>('SELECT id, customer_id, total FROM orders WHERE id = $1', [orderId]);
    return res.rows[0] ?? null;
  }

  async updateOrderPaymentStatus(
    client: PoolClient,
    orderId: string,
    paymentStatus: PaymentStatus
  ): Promise<void> {
    await client.query(
      'UPDATE orders SET payment_status = $2 WHERE id = $1',
      [orderId, paymentStatus]
    );
  }

  async insertPaymentEvent(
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
}
