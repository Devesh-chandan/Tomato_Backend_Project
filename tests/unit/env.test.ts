import { describe, it, expect } from 'vitest';
import { loadEnv } from '../../src/config/env.js';

describe('loadEnv', () => {
  it('parses valid environment variables with defaults', () => {
    const env = loadEnv({
      DATABASE_URL: 'postgresql://tomato:tomato@localhost:5432/tomato',
      REDIS_URL: 'redis://localhost:6379',
      JWT_SECRET: 'super-secret-key-at-least-16-chars',
    });

    expect(env.ROLE).toBe('api');
    expect(env.PORT).toBe(3000);
    expect(env.PAYMENT_WEBHOOK_SECRET).toBe('whsec_aiopen_r2_test');
    expect(env.EVAL_HOOKS_ENABLED).toBe(false);
    expect(env.OFFER_TTL_S).toBe(30);
    expect(env.RIDER_STALE_S).toBe(60);
    expect(env.DISPATCH_RADIUS_M).toBe(3000);
  });

  it('throws on missing required variables', () => {
    expect(() => loadEnv({})).toThrow(/Invalid environment configuration/);
  });

  it('throws when JWT_SECRET is too short', () => {
    expect(() =>
      loadEnv({
        DATABASE_URL: 'postgresql://localhost/db',
        REDIS_URL: 'redis://localhost:6379',
        JWT_SECRET: 'short',
      })
    ).toThrow(/Invalid environment configuration/);
  });
});
