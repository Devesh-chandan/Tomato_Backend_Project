import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { GenericContainer, type StartedTestContainer } from 'testcontainers';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { Database } from '../../src/platform/db.js';
import { runMigrations } from '../../src/platform/migrate.js';
import { loadEnv } from '../../src/config/env.js';
import { buildApp } from '../../src/app.js';
import { DispatchQueue } from '../../src/platform/queue.js';

describe('Phase 5 integration: SSE tracking & ETA', () => {
  let pgContainer: StartedTestContainer;
  let redisContainer: StartedTestContainer;
  let db: Database;
  let redis: Redis;
  let queue: DispatchQueue;
  let app: FastifyInstance;
  let baseUrl: string;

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
      JWT_SECRET: 'tracking-test-secret-key-32-chars!',
      EVAL_HOOKS_ENABLED: 'true',
      LOG_LEVEL: 'silent',
    });

    db = new Database(dbUrl);
    await runMigrations(db);
    redis = new Redis(redisUrl, { maxRetriesPerRequest: null });
    queue = new DispatchQueue(redis);
    app = await buildApp({ env, db, redis, queue });
    baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
  }, 120000);

  afterAll(async () => {
    await queue?.close();
    await app?.close();
    await redis?.quit();
    await db?.close();
    await pgContainer?.stop();
    await redisContainer?.stop();
  });

  it('rejects unauthorized customer and streams snapshot + rider_location + eta for owner', async () => {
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
      riders: Array<{ id: string; token: string }>;
      restaurants: Array<{ id: string; token: string }>;
      customers: Array<{ id: string; token: string }>;
    }>();
    const c1 = actors.customers[0]!;
    const c2 = actors.customers[1]!;
    const rest = actors.restaurants[0]!;
    const rider = actors.riders[0]!;

    const orderRes = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: {
        authorization: `Bearer ${c1.token}`,
        'idempotency-key': 'track-1',
      },
      payload: {
        restaurant_id: rest.id,
        items: [{ name: 'Idli', qty: 2, price: 60 }],
        delivery: { lat: 12.98, lng: 77.6 },
      },
    });
    const order = orderRes.json<{ id: string }>();

    // Another customer gets 403
    const forbiddenRes = await fetch(`${baseUrl}/api/orders/${order.id}/track`, {
      headers: { authorization: `Bearer ${c2.token}` },
    });
    expect(forbiddenRes.status).toBe(403);

    // Assign rider directly for tracking test
    await db.query('UPDATE orders SET rider_id = $2, status = $3 WHERE id = $1', [
      order.id,
      rider.id,
      'PICKED_UP',
    ]);
    await redis.sadd(`rider:${rider.id}:orders`, order.id);

    const controller = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/orders/${order.id}/track`, {
      headers: { authorization: `Bearer ${c1.token}` },
      signal: controller.signal,
    });
    expect(sseRes.status).toBe(200);

    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    // Send a rider location ping
    await app.inject({
      method: 'POST',
      url: `/api/riders/${rider.id}/location`,
      headers: { authorization: `Bearer ${rider.token}` },
      payload: { lat: 12.975, lng: 77.597 },
    });

    while (!buffer.includes('event: eta')) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
    }

    controller.abort();
    expect(buffer).toContain('event: snapshot');
    expect(buffer).toContain('event: rider_location');
    expect(buffer).toContain('event: eta');
  });
});
