import type { PoolClient } from 'pg';
import type { Database } from '../../platform/db.js';
import type { OrderStatus } from '../orders/domain/state-machine.js';

export interface OrderDispatchInfo {
  id: string;
  restaurant_id: string;
  status: OrderStatus;
  rider_id: string | null;
  drop_lat: number | null;
  drop_lng: number | null;
  rest_lat: number;
  rest_lng: number;
}

export class DispatchRepository {
  constructor(private readonly db: Database) {}

  async getOrderRestaurantLocation(orderId: string): Promise<{
    rest_lat: number;
    rest_lng: number;
    drop_lat: number | null;
    drop_lng: number | null;
    restaurant_id: string;
  } | null> {
    const res = await this.db.query<{
      rest_lat: number;
      rest_lng: number;
      drop_lat: number | null;
      drop_lng: number | null;
      restaurant_id: string;
    }>(
      `SELECT r.lat AS rest_lat, r.lng AS rest_lng, o.drop_lat, o.drop_lng, o.restaurant_id
       FROM orders o
       JOIN restaurants r ON r.id = o.restaurant_id
       WHERE o.id = $1`,
      [orderId]
    );
    return res.rows[0] ?? null;
  }

  async lockOrderForDispatch(
    client: PoolClient,
    orderId: string
  ): Promise<{
    id: string;
    status: OrderStatus;
    rider_id: string | null;
  } | null> {
    const res = await client.query<{
      id: string;
      status: OrderStatus;
      rider_id: string | null;
    }>('SELECT id, status, rider_id FROM orders WHERE id = $1 FOR UPDATE', [
      orderId,
    ]);
    return res.rows[0] ?? null;
  }

  async hasPendingOffer(client: PoolClient, orderId: string): Promise<boolean> {
    const res = await client.query<{ id: string }>(
      `SELECT id FROM offers WHERE order_id = $1 AND status = 'PENDING'`,
      [orderId]
    );
    return (res.rowCount ?? 0) > 0;
  }

  async getRoundAndTriedRiders(
    client: PoolClient,
    orderId: string
  ): Promise<{ round: number; triedRiderIds: Set<string> }> {
    const maxRes = await client.query<{ max_round: number | null }>(
      'SELECT MAX(round) AS max_round FROM offers WHERE order_id = $1',
      [orderId]
    );
    const round = maxRes.rows[0]?.max_round ?? 1;
    const triedRes = await client.query<{ rider_id: string }>(
      'SELECT rider_id FROM offers WHERE order_id = $1 AND round = $2',
      [orderId, round]
    );
    return {
      round,
      triedRiderIds: new Set(triedRes.rows.map((r) => r.rider_id)),
    };
  }

  async reserveRiderSlot(
    client: PoolClient,
    riderId: string
  ): Promise<boolean> {
    const res = await client.query<{ id: string }>(
      `UPDATE riders
       SET load = load + 1
       WHERE id = $1 AND load < capacity
       RETURNING id`,
      [riderId]
    );
    return (res.rowCount ?? 0) > 0;
  }

  async insertPendingOffer(
    client: PoolClient,
    params: {
      id: string;
      orderId: string;
      riderId: string;
      distanceM: number;
      round: number;
      ttlSeconds: number;
    }
  ): Promise<void> {
    await client.query(
      `INSERT INTO offers (id, order_id, rider_id, status, distance_m, round, expires_at)
       VALUES ($1, $2, $3, 'PENDING', $4, $5, clock_timestamp() + ($6 || ' seconds')::interval)`,
      [
        params.id,
        params.orderId,
        params.riderId,
        params.distanceM,
        params.round,
        params.ttlSeconds.toString(),
      ]
    );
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

  async hasRecentNoRiderEvent(
    client: PoolClient,
    orderId: string
  ): Promise<boolean> {
    const res = await client.query<{ id: string }>(
      `SELECT id FROM order_events
       WHERE order_id = $1
         AND type = 'NO_RIDER'
         AND created_at > clock_timestamp() - interval '15 seconds'
       LIMIT 1`,
      [orderId]
    );
    return (res.rowCount ?? 0) > 0;
  }

  async getOfferSummary(offerId: string): Promise<{
    id: string;
    order_id: string;
    rider_id: string;
    status: string;
  } | null> {
    const res = await this.db.query<{
      id: string;
      order_id: string;
      rider_id: string;
      status: string;
    }>('SELECT id, order_id, rider_id, status FROM offers WHERE id = $1', [
      offerId,
    ]);
    return res.rows[0] ?? null;
  }

  async acceptOfferAtomic(
    client: PoolClient,
    offerId: string,
    riderId: string
  ): Promise<
    | { outcome: 'ACCEPTED'; orderId: string }
    | { outcome: 'ALREADY_ACCEPTED'; orderId: string }
    | { outcome: 'EXPIRED'; orderId: string }
    | { outcome: 'NOT_AVAILABLE'; orderId: string }
  > {
    const res = await client.query<{ order_id: string }>(
      `UPDATE offers
       SET status = 'ACCEPTED'
       WHERE id = $1
         AND rider_id = $2
         AND status = 'PENDING'
         AND expires_at > clock_timestamp()
       RETURNING order_id`,
      [offerId, riderId]
    );

    if ((res.rowCount ?? 0) > 0) {
      const orderId = res.rows[0]!.order_id;
      await client.query('UPDATE orders SET rider_id = $2 WHERE id = $1', [
        orderId,
        riderId,
      ]);
      return { outcome: 'ACCEPTED', orderId };
    }

    const current = await client.query<{
      order_id: string;
      status: string;
      is_expired: boolean;
    }>(
      `SELECT order_id, status, (expires_at <= clock_timestamp()) AS is_expired
       FROM offers
       WHERE id = $1`,
      [offerId]
    );
    const row = current.rows[0];
    if (!row) {
      return { outcome: 'NOT_AVAILABLE', orderId: '' };
    }
    if (row.status === 'ACCEPTED') {
      return { outcome: 'ALREADY_ACCEPTED', orderId: row.order_id };
    }
    if (row.status === 'EXPIRED' || row.is_expired) {
      return { outcome: 'EXPIRED', orderId: row.order_id };
    }
    return { outcome: 'NOT_AVAILABLE', orderId: row.order_id };
  }

  async listPendingOffersForRider(
    riderId: string
  ): Promise<Array<{ offer_id: string; order_id: string }>> {
    const res = await this.db.query<{ offer_id: string; order_id: string }>(
      `SELECT id AS offer_id, order_id
       FROM offers
       WHERE rider_id = $1
         AND status = 'PENDING'
         AND expires_at > clock_timestamp()
       ORDER BY created_at ASC`,
      [riderId]
    );
    return res.rows;
  }

  async expireOfferAtomic(
    client: PoolClient,
    offerId: string
  ): Promise<{ orderId: string; riderId: string } | null> {
    const res = await client.query<{ order_id: string; rider_id: string }>(
      `UPDATE offers
       SET status = 'EXPIRED'
       WHERE id = $1
         AND status = 'PENDING'
         AND expires_at <= clock_timestamp()
       RETURNING order_id, rider_id`,
      [offerId]
    );
    const row = res.rows[0];
    if (!row) return null;

    await client.query(
      'UPDATE riders SET load = load - 1 WHERE id = $1 AND load > 0',
      [row.rider_id]
    );
    await this.insertOrderEvent(client, row.order_id, 'OFFER_EXPIRED', {
      offer_id: offerId,
      rider_id: row.rider_id,
    });
    return { orderId: row.order_id, riderId: row.rider_id };
  }

  async findOverduePendingOfferIds(limit = 100): Promise<string[]> {
    const res = await this.db.query<{ id: string }>(
      `SELECT id FROM offers
       WHERE status = 'PENDING' AND expires_at <= clock_timestamp()
       LIMIT $1`,
      [limit]
    );
    return res.rows.map((r) => r.id);
  }

  async findReadyOrdersNeedingDispatch(limit = 100): Promise<string[]> {
    const res = await this.db.query<{ id: string }>(
      `SELECT o.id
       FROM orders o
       WHERE o.status = 'READY'
         AND o.rider_id IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM offers f
           WHERE f.order_id = o.id AND f.status = 'PENDING'
         )
       ORDER BY o.ready_at ASC NULLS LAST
       LIMIT $1`,
      [limit]
    );
    return res.rows.map((r) => r.id);
  }

  async findActiveAssignedOrders(): Promise<
    Array<{ id: string; status: OrderStatus; rider_id: string }>
  > {
    const res = await this.db.query<{
      id: string;
      status: OrderStatus;
      rider_id: string;
    }>(
      `SELECT id, status, rider_id
       FROM orders
       WHERE status IN ('READY', 'PICKED_UP') AND rider_id IS NOT NULL`
    );
    return res.rows;
  }

  async revokeStaleRiderBeforePickup(
    client: PoolClient,
    orderId: string,
    riderId: string
  ): Promise<boolean> {
    const order = await this.lockOrderForDispatch(client, orderId);
    if (!order || order.status !== 'READY' || order.rider_id !== riderId) {
      return false;
    }

    await client.query(
      `UPDATE offers SET status = 'REVOKED'
       WHERE order_id = $1 AND rider_id = $2 AND status = 'ACCEPTED'`,
      [orderId, riderId]
    );
    await client.query('UPDATE orders SET rider_id = NULL WHERE id = $1', [
      orderId,
    ]);
    await client.query(
      'UPDATE riders SET load = load - 1 WHERE id = $1 AND load > 0',
      [riderId]
    );
    await this.insertOrderEvent(client, orderId, 'OFFER_REVOKED', {
      rider_id: riderId,
      reason: 'RIDER_OFFLINE_BEFORE_PICKUP',
    });
    return true;
  }

  async recordRiderOfflineAfterPickup(
    orderId: string,
    riderId: string
  ): Promise<void> {
    await this.db.withTransaction(async (client) => {
      const existing = await client.query<{ id: string }>(
        `SELECT id FROM order_events
         WHERE order_id = $1
           AND type = 'RIDER_OFFLINE'
           AND created_at > clock_timestamp() - interval '60 seconds'
         LIMIT 1`,
        [orderId]
      );
      if ((existing.rowCount ?? 0) === 0) {
        await this.insertOrderEvent(client, orderId, 'RIDER_OFFLINE', {
          rider_id: riderId,
        });
      }
    });
  }

  async fetchUnpublishedEvents(limit = 200): Promise<
    Array<{
      id: string;
      order_id: string;
      type: string;
      data: Record<string, unknown>;
    }>
  > {
    const res = await this.db.query<{
      id: string;
      order_id: string;
      type: string;
      data: Record<string, unknown>;
    }>(
      `SELECT id, order_id, type, data
       FROM order_events
       WHERE published_at IS NULL
       ORDER BY id ASC
       LIMIT $1`,
      [limit]
    );
    return res.rows;
  }

  async markEventsPublished(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.db.query(
      `UPDATE order_events SET published_at = now() WHERE id = ANY($1::bigint[])`,
      [ids]
    );
  }

  async countWaitingReadyOrders(): Promise<number> {
    const res = await this.db.query<{ count: string }>(
      `SELECT count(*) FROM orders WHERE status = 'READY' AND rider_id IS NULL`
    );
    return Number(res.rows[0]!.count);
  }

  async countFreeRiderSlots(): Promise<number> {
    const res = await this.db.query<{ free: string }>(
      `SELECT COALESCE(SUM(capacity - load), 0) AS free FROM riders`
    );
    return Number(res.rows[0]!.free);
  }

  async findActiveSameRestaurantOrders(
    restaurantId: string,
    excludeOrderId: string
  ): Promise<
    Array<{
      riderId: string;
      dropLat: number | null;
      dropLng: number | null;
    }>
  > {
    const res = await this.db.query<{
      rider_id: string;
      drop_lat: number | null;
      drop_lng: number | null;
    }>(
      `SELECT rider_id, drop_lat, drop_lng
       FROM orders
       WHERE restaurant_id = $1
         AND id <> $2
         AND status = 'READY'
         AND rider_id IS NOT NULL`,
      [restaurantId, excludeOrderId]
    );
    return res.rows.map((r) => ({
      riderId: r.rider_id,
      dropLat: r.drop_lat,
      dropLng: r.drop_lng,
    }));
  }
}
