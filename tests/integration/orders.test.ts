import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { GenericContainer, type StartedTestContainer } from 'testcontainers';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { Database } from '../../src/platform/db.js';
import { runMigrations } from '../../src/platform/migrate.js';
import { loadEnv } from '../../src/config/env.js';
import { buildApp } from '../../src/app.js';

describe('Phase 2 integration: auth, eval actors, idempotency, transitions', () => {
  let pgContainer: StartedTestContainer;
  let redisContainer: StartedTestContainer;
  let db: Database;
  let redis: Redis;
  let app: FastifyInstance;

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

    const env = loadEnv({
      DATABASE_URL: dbUrl,
      REDIS_URL: redisUrl,
      JWT_SECRET: 'integration-test-secret-key-32-chars',
      EVAL_HOOKS_ENABLED: 'true',
      LOG_LEVEL: 'silent',
    });

    db = new Database(dbUrl);
    await runMigrations(db);
    redis = new Redis(redisUrl, { maxRetriesPerRequest: null });
    app = await buildApp({ env, db, redis });
  }, 120000);

  afterAll(async () => {
    await app?.close();
    await redis?.quit();
    await db?.close();
    await pgContainer?.stop();
    await redisContainer?.stop();
  });

  it('creates 20 parallel orders with the same idempotency key and produces exactly 1 order', async () => {
    const evalRes = await app.inject({
      method: 'POST',
      url: '/api/eval/actors',
      payload: {
        riders: 1,
        restaurants: 1,
        customers: 1,
        near: { lat: 12.9716, lng: 77.5946 },
        rider_capacity: 2,
      },
    });
    expect(evalRes.statusCode).toBe(200);
    const actors = evalRes.json<{
      customers: Array<{ id: string; token: string }>;
      restaurants: Array<{ id: string; token: string }>;
    }>();
    const customer = actors.customers[0]!;
    const restaurant = actors.restaurants[0]!;

    const body = {
      restaurant_id: restaurant.id,
      items: [{ name: 'Margherita', qty: 2, price: 250 }],
      delivery: { lat: 12.98, lng: 77.6 },
    };

    const responses = await Promise.all(
      Array.from({ length: 20 }, () =>
        app.inject({
          method: 'POST',
          url: '/api/orders',
          headers: {
            authorization: `Bearer ${customer.token}`,
            'idempotency-key': 'idem-parallel-1',
          },
          payload: body,
        })
      )
    );

    const orderIds = new Set(
      responses.map((r) => {
        expect(r.statusCode).toBe(201);
        return r.json<{ id: string }>().id;
      })
    );
    expect(orderIds.size).toBe(1);

    const reuseRes = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: {
        authorization: `Bearer ${customer.token}`,
        'idempotency-key': 'idem-parallel-1',
      },
      payload: {
        restaurant_id: restaurant.id,
        items: [{ name: 'Different', qty: 1, price: 100 }],
      },
    });
    expect(reuseRes.statusCode).toBe(422);
  });

  it('enforces order ownership and rejects unpaid acceptance', async () => {
    const evalRes = await app.inject({
      method: 'POST',
      url: '/api/eval/actors',
      payload: {
        riders: 1,
        restaurants: 1,
        customers: 2,
        near: { lat: 12.9716, lng: 77.5946 },
        rider_capacity: 2,
      },
    });
    const actors = evalRes.json<{
      customers: Array<{ id: string; token: string }>;
      restaurants: Array<{ id: string; token: string }>;
    }>();
    const c1 = actors.customers[0]!;
    const c2 = actors.customers[1]!;
    const rest = actors.restaurants[0]!;

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: {
        authorization: `Bearer ${c1.token}`,
        'idempotency-key': 'idem-own-1',
      },
      payload: {
        restaurant_id: rest.id,
        items: [{ name: 'Pasta', qty: 1, price: 300 }],
      },
    });
    expect(createRes.statusCode).toBe(201);
    const order = createRes.json<{ id: string; status: string; total: number }>();
    expect(order.status).toBe('PLACED');
    expect(order.total).toBe(300);

    const otherGet = await app.inject({
      method: 'GET',
      url: `/api/orders/${order.id}`,
      headers: { authorization: `Bearer ${c2.token}` },
    });
    expect(otherGet.statusCode).toBe(403);

    const acceptUnpaid = await app.inject({
      method: 'POST',
      url: `/api/orders/${order.id}/status`,
      headers: { authorization: `Bearer ${rest.token}` },
      payload: { status: 'ACCEPTED' },
    });
    expect(acceptUnpaid.statusCode).toBe(409);
    expect(acceptUnpaid.json<{ error: { code: string } }>().error.code).toBe(
      'PAYMENT_REQUIRED'
    );
  });
});
