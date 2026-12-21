import { describe, expect, it, vi } from 'vitest';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { createGlobalRateLimitHook } from '../../src/platform/rate-limit.js';

function makeMockReply() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let body: unknown = null;

  const reply = {
    header(name: string, val: string) {
      headers[name] = val;
      return reply;
    },
    status(code: number) {
      statusCode = code;
      return reply;
    },
    send(payload: unknown) {
      body = payload;
      return reply;
    },
  } as unknown as FastifyReply;

  return {
    reply,
    getStatus: () => statusCode,
    getBody: () => body,
    getHeaders: () => headers,
  };
}

describe('createGlobalRateLimitHook', () => {
  it('allows requests under limit and sets rate limit headers', async () => {
    const redis = {
      incr: vi.fn().mockResolvedValue(1),
      expire: vi.fn().mockResolvedValue(1),
    } as unknown as Redis;

    const hook = createGlobalRateLimitHook(redis, {
      enabled: true,
      maxRequests: 10,
      windowSeconds: 60,
    });

    const mock = makeMockReply();
    const req = {
      url: '/api/orders',
      ip: '127.0.0.1',
      id: 'req-1',
    } as unknown as FastifyRequest;

    await hook(req, mock.reply);

    expect(mock.getStatus()).toBe(200);
    expect(mock.getHeaders()['X-RateLimit-Limit']).toBe('10');
    expect(mock.getHeaders()['X-RateLimit-Remaining']).toBe('9');
  });

  it('returns 429 RATE_LIMITED when limit is exceeded', async () => {
    const redis = {
      incr: vi.fn().mockResolvedValue(11),
      expire: vi.fn().mockResolvedValue(1),
    } as unknown as Redis;

    const hook = createGlobalRateLimitHook(redis, {
      enabled: true,
      maxRequests: 10,
      windowSeconds: 60,
    });

    const mock = makeMockReply();
    const req = {
      url: '/api/orders',
      ip: '127.0.0.1',
      id: 'req-2',
    } as unknown as FastifyRequest;

    await hook(req, mock.reply);

    expect(mock.getStatus()).toBe(429);
    expect(mock.getHeaders()['Retry-After']).toBe('60');
    expect(mock.getBody()).toMatchObject({
      error: { code: 'RATE_LIMITED', request_id: 'req-2' },
    });
  });

  it('skips exempt paths like /health and /metrics', async () => {
    const incrMock = vi.fn();
    const redis = {
      incr: incrMock,
      expire: vi.fn(),
    } as unknown as Redis;

    const hook = createGlobalRateLimitHook(redis, {
      enabled: true,
      maxRequests: 1,
      windowSeconds: 60,
    });

    const mock = makeMockReply();
    const req = {
      url: '/metrics',
      ip: '127.0.0.1',
      id: 'req-3',
    } as unknown as FastifyRequest;

    await hook(req, mock.reply);
    expect(incrMock).not.toHaveBeenCalled();
  });
});
