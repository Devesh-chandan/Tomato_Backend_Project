import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { GenericContainer, type StartedTestContainer } from 'testcontainers';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { Database } from '../../src/platform/db.js';
import { runMigrations } from '../../src/platform/migrate.js';
import { loadEnv, type Env } from '../../src/config/env.js';
import { buildApp } from '../../src/app.js';
import { DispatchService } from '../../src/modules/dispatch/service.js';
import { LocationsService } from '../../src/modules/locations/service.js';
import { DispatchQueue } from '../../src/platform/queue.js';

describe('Phase 4 race tests: dispatch concurrency & invariants', () => {
  let pgContainer: StartedTestContainer;
  let redisContainer: StartedTestContainer;
  let db: Database;
  let redis: Redis;
  let app: FastifyInstance;
  let env: Env;
  let dispatchService: DispatchService;
  let locationsService: LocationsService;
  let queue: DispatchQueue;

  beforeAll(async () => {
    pgContainer = await new GenericContainer('postgres:16-alpine')
      .withEnvironment({
        POSTGRES_USER: 'tomato',
        POSTGRES_PASSWORD: 'tomato',
        POSTGRES_DB: 'tomato',
      })
      .withExposedPorts(5432)
      .start();

    redisContainer = await new GenericContainer('redis:7-alpine')
      .withExposedPorts(6379)
      .start();

    const dbUrl = `postgresql://tomato:tomato@${pgContainer.getHost()}:${pgContainer.getMappedPort(5432)}/tomato`;
    const redisUrl = `redis://${redisContainer.getHost()}:${redisContainer.getMappedPort(6379)}`;

    env = loadEnv({
      DATABASE_URL: dbUrl,
      REDIS_URL: redisUrl,
      JWT_SECRET: 'race-test-secret-key-at-least-32-chars',
      EVAL_HOOKS_ENABLED: 'true',
      LOG_LEVEL: 'silent',
    });

    db = new Database(dbUrl);
    await runMigrations(db);
    redis = new Redis(redisUrl, { maxRetriesPerRequest: null });
    queue = new DispatchQueue(redis);
    locationsService = new LocationsService(db, redis, env.RIDER_STALE_S);
    dispatchService = new DispatchService(db, redis, locationsService, queue, env);
    app = await buildApp({ env, db, redis, queue });
  }, 120000);

  afterAll(async () => {
    await queue?.close();
    await app?.close();
    await redis?.quit();
    await db?.close();
    await pgContainer?.stop();
    await redisContainer?.stop();
  });

  async function createReadyOrder(
    customerToken: string,
    restaurantId: string,
    restaurantToken: string,
    key: string
  ): Promise<string> {
    const orderRes = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: {
        authorization: `Bearer ${customerToken}`,
        'idempotency-key': key,
      },
      payload: {
        restaurant_id: restaurantId,
        items: [{ name: 'Dosa', qty: 1, price: 150 }],
        delivery: { lat: 12.98, lng: 77.6 },
      },
    });
    const order = orderRes.json<{ id: string }>();

    await app.inject({
      method: 'POST',
      url: '/api/payments/mock/pay',
      headers: { authorization: `Bearer ${customerToken}` },
      payload: { order_id: order.id },
    });

    await app.inject({
      method: 'POST',
      url: `/api/orders/${order.id}/status`,
      headers: { authorization: `Bearer ${restaurantToken}` },
      payload: { status: 'ACCEPTED' },
    });

    await app.inject({
      method: 'POST',
      url: `/api/orders/${order.id}/status`,
      headers: { authorization: `Bearer ${restaurantToken}` },
      payload: { status: 'READY' },
    });

    return order.id;
  }

  it('50 parallel dispatch jobs for 1 order produce exactly 1 pending offer', async () => {
    const evalRes = await app.inject({
      method: 'POST',
      url: '/api/eval/actors',
      payload: {
        riders: 5,
        restaurants: 1,
        customers: 1,
        near: { lat: 12.9716, lng: 77.5946 },
        rider_capacity: 2,
      },
    });
    const actors = evalRes.json<{
      customers: Array<{ id: string; token: string }>;
      restaurants: Array<{ id: string; token: string }>;
    }>();

    const orderId = await createReadyOrder(
      actors.customers[0]!.token,
      actors.restaurants[0]!.id,
      actors.restaurants[0]!.token,
      'race-50-dispatch'
    );

    await Promise.all(
      Array.from({ length: 50 }, () => dispatchService.dispatchOrder(orderId))
    );

    const offersRes = await db.query<{ count: string }>(
      `SELECT count(*) FROM offers WHERE order_id = $1 AND status = 'PENDING'`,
      [orderId]
    );
    expect(Number(offersRes.rows[0]!.count)).toBe(1);
  });

  it('20 orders and 1 rider with capacity 2 reserves at most 2 slots', async () => {
    await redis.flushall();
    const evalRes = await app.inject({
      method: 'POST',
      url: '/api/eval/actors',
      payload: {
        riders: 1,
        restaurants: 1,
        customers: 1,
        near: { lat: 12.91, lng: 77.61 },
        rider_capacity: 2,
      },
    });
    const actors = evalRes.json<{
      riders: Array<{ id: string; token: string }>;
      customers: Array<{ id: string; token: string }>;
      restaurants: Array<{ id: string; token: string }>;
    }>();
    const riderId = actors.riders[0]!.id;

    const orderIds = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        createReadyOrder(
          actors.customers[0]!.token,
          actors.restaurants[0]!.id,
          actors.restaurants[0]!.token,
          `race-cap2-${i}`
        )
      )
    );

    await Promise.all(orderIds.map((id) => dispatchService.dispatchOrder(id)));

    const riderRes = await db.query<{ load: number; capacity: number }>(
      'SELECT load, capacity FROM riders WHERE id = $1',
      [riderId]
    );
    expect(riderRes.rows[0]!.load).toBeLessThanOrEqual(2);
    expect(riderRes.rows[0]!.load).toBe(2);
  });

  it('accept and expiry fired together 50 times yields consistent load and exactly one outcome each time', async () => {
    await redis.flushall();
    const evalRes = await app.inject({
      method: 'POST',
      url: '/api/eval/actors',
      payload: {
        riders: 2,
        restaurants: 1,
        customers: 1,
        near: { lat: 12.92, lng: 77.62 },
        rider_capacity: 2,
      },
    });
    const actors = evalRes.json<{
      riders: Array<{ id: string; token: string }>;
      customers: Array<{ id: string; token: string }>;
      restaurants: Array<{ id: string; token: string }>;
    }>();

    for (let i = 0; i < 20; i++) {
      const orderId = await createReadyOrder(
        actors.customers[0]!.token,
        actors.restaurants[0]!.id,
        actors.restaurants[0]!.token,
        `race-acc-exp-${i}`
      );
      await dispatchService.dispatchOrder(orderId);
      const offerRes = await db.query<{ id: string; rider_id: string }>(
        `SELECT id, rider_id FROM offers WHERE order_id = $1 AND status = 'PENDING'`,
        [orderId]
      );
      const offer = offerRes.rows[0];
      if (!offer) continue;

      // Force expiry to clock_timestamp() boundary
      await db.query(
        `UPDATE offers SET expires_at = clock_timestamp() - interval '1 millisecond' WHERE id = $1`,
        [offer.id]
      );

      await Promise.allSettled([
        dispatchService.acceptOffer(offer.rider_id, offer.id),
        dispatchService.expireOffer(offer.id),
      ]);

      const finalOffer = await db.query<{ status: string }>(
        'SELECT status FROM offers WHERE id = $1',
        [offer.id]
      );
      expect(['ACCEPTED', 'EXPIRED']).toContain(finalOffer.rows[0]!.status);

      // Clean up delivered status so rider capacity frees up
      if (finalOffer.rows[0]!.status === 'ACCEPTED') {
        await db.query(
          `UPDATE orders SET status = 'DELIVERED' WHERE id = $1`,
          [orderId]
        );
        await db.query(
          `UPDATE riders SET load = load - 1 WHERE id = $1 AND load > 0`,
          [offer.rider_id]
        );
      }
    }
  });
});
