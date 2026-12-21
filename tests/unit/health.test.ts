import { describe, it, expect } from 'vitest';
import type { Redis } from 'ioredis';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/config/env.js';
import type { Database } from '../../src/platform/db.js';
import type { DispatchQueue } from '../../src/platform/queue.js';

const mockQueue = {} as unknown as DispatchQueue;

function makeEnv() {
  return loadEnv({
    DATABASE_URL: 'postgresql://tomato:tomato@localhost:5432/tomato',
    REDIS_URL: 'redis://localhost:6379',
    JWT_SECRET: 'test-secret-key-123456',
    LOG_LEVEL: 'silent',
  });
}

describe('Phase 1 skeleton routes', () => {
  it('returns 200 on GET /health when Postgres and Redis are healthy', async () => {
    const mockDb = {
      healthCheck: () => Promise.resolve(true),
    } as unknown as Database;
    const mockRedis = {
      ping: () => Promise.resolve('PONG'),
    } as unknown as Redis;

    const app = await buildApp({ env: makeEnv(), db: mockDb, redis: mockRedis, queue: mockQueue });
    const res = await app.inject({ method: 'GET', url: '/health' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      status: 'ok',
      postgres: 'ok',
      redis: 'ok',
    });
    await app.close();
  });

  it('returns 503 on GET /health when Postgres or Redis is down', async () => {
    const mockDb = {
      healthCheck: () => Promise.resolve(false),
    } as unknown as Database;
    const mockRedis = {
      ping: () => Promise.resolve('PONG'),
    } as unknown as Redis;

    const app = await buildApp({ env: makeEnv(), db: mockDb, redis: mockRedis, queue: mockQueue });
    const res = await app.inject({ method: 'GET', url: '/health' });

    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({
      status: 'degraded',
      postgres: 'down',
      redis: 'ok',
    });
    await app.close();
  });

  it('serves OpenAPI docs at /docs and /docs/json', async () => {
    const mockDb = {
      healthCheck: () => Promise.resolve(true),
    } as unknown as Database;
    const mockRedis = {
      ping: () => Promise.resolve('PONG'),
    } as unknown as Redis;

    const app = await buildApp({ env: makeEnv(), db: mockDb, redis: mockRedis, queue: mockQueue });
    const docsRes = await app.inject({ method: 'GET', url: '/docs/json' });

    expect(docsRes.statusCode).toBe(200);
    const body = docsRes.json<{ openapi: string; info: { title: string } }>();
    expect(body.openapi).toMatch(/^3\./);
    expect(body.info.title).toBe('Tomato Delivery & Dispatch API');
    await app.close();
  });

  it('returns standard error format on 404', async () => {
    const mockDb = {
      healthCheck: () => Promise.resolve(true),
    } as unknown as Database;
    const mockRedis = {
      ping: () => Promise.resolve('PONG'),
    } as unknown as Redis;

    const app = await buildApp({ env: makeEnv(), db: mockDb, redis: mockRedis, queue: mockQueue });
    const res = await app.inject({ method: 'GET', url: '/nonexistent' });

    expect(res.statusCode).toBe(404);
    const body = res.json<{
      error: { code: string; message: string; request_id: string };
    }>();
    expect(body.error.code).toBe('NOT_FOUND');
    expect(typeof body.error.request_id).toBe('string');
    await app.close();
  });
});
