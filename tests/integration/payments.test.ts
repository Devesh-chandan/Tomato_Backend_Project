import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { GenericContainer, type StartedTestContainer } from 'testcontainers';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { Database } from '../../src/platform/db.js';
import { runMigrations } from '../../src/platform/migrate.js';
import { loadEnv } from '../../src/config/env.js';
import { buildApp } from '../../src/app.js';
import { computeWebhookSignature } from '../../src/modules/payments/domain/signature.js';

describe('Phase 3 integration: payment webhook & mock provider', () => {
  let pgContainer: StartedTestContainer;
  let redisContainer: StartedTestContainer;
  let db: Database;
  let redis: Redis;
  let app: FastifyInstance;
  const secret = 'whsec_aiopen_r2_test';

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
      PAYMENT_WEBHOOK_SECRET: secret,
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

  it('verifies signature, rejects amount mismatch without recording replay, and processes duplicate idempotently', async () => {
    const evalRes = await app.inject({
      method: 'POST',
      url: '/api/eval/actors',
      payload: {
        riders: 0,
        restaurants: 1,
        customers: 1,
        near: { lat: 12.9716, lng: 77.5946 },
      },
    });
    const actors = evalRes.json<{
      customers: Array<{ id: string; token: string }>;
      restaurants: Array<{ id: string; token: string }>;
    }>();
    const customer = actors.customers[0]!;
    const restaurant = actors.restaurants[0]!;

    const orderRes = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: {
        authorization: `Bearer ${customer.token}`,
        'idempotency-key': 'pay-order-1',
      },
      payload: {
        restaurant_id: restaurant.id,
        items: [{ name: 'Biryani', qty: 2, price: 200 }],
      },
    });
    const order = orderRes.json<{ id: string; total: number }>();
    expect(order.total).toBe(400);

    const nowSec = Math.floor(Date.now() / 1000);
    const badAmountBody = JSON.stringify({
      id: 'evt_bad_amount',
      type: 'payment.succeeded',
      data: { order_id: order.id, amount: 100 },
    });
    const badAmountSig = computeWebhookSignature(secret, nowSec, badAmountBody);
    const badRes = await app.inject({
      method: 'POST',
      url: '/api/payments/webhook',
      headers: {
        'content-type': 'application/json',
        'x-signature': `t=${nowSec},v1=${badAmountSig}`,
      },
      payload: badAmountBody,
    });
    expect(badRes.statusCode).toBe(422);

    const goodBody = JSON.stringify({
      id: 'evt_good_1',
      type: 'payment.succeeded',
      data: { order_id: order.id, amount: 400 },
    });
    const goodSig = computeWebhookSignature(secret, nowSec, goodBody);
    const okRes = await app.inject({
      method: 'POST',
      url: '/api/payments/webhook',
      headers: {
        'content-type': 'application/json',
        'x-signature': `t=${nowSec},v1=${goodSig}`,
      },
      payload: goodBody,
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json()).toEqual({ received: true, duplicate: false });

    // Replay returns duplicate: true and changes nothing
    const replayRes = await app.inject({
      method: 'POST',
      url: '/api/payments/webhook',
      headers: {
        'content-type': 'application/json',
        'x-signature': `t=${nowSec},v1=${goodSig}`,
      },
      payload: goodBody,
    });
    expect(replayRes.statusCode).toBe(200);
    expect(replayRes.json()).toEqual({ received: true, duplicate: true });

    // Now restaurant can accept the paid order
    const acceptRes = await app.inject({
      method: 'POST',
      url: `/api/orders/${order.id}/status`,
      headers: { authorization: `Bearer ${restaurant.token}` },
      payload: { status: 'ACCEPTED' },
    });
    expect(acceptRes.statusCode).toBe(200);
    expect(acceptRes.json<{ status: string }>().status).toBe('ACCEPTED');
  });
});
