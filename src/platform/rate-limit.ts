import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { AppError, formatErrorResponse } from './errors.js';

export interface RouteRateLimitOptions {
  prefix: string;
  limit: number;
  windowSeconds: number;
}

export interface GlobalRateLimitOptions {
  enabled: boolean;
  maxRequests: number;
  windowSeconds: number;
}

const EXEMPT_PREFIXES = [
  '/health',
  '/metrics',
  '/docs',
  '/assets',
  '/api/ops',
  '/api/eval',
];

function isExemptPath(url: string): boolean {
  const path = url.split('?')[0] ?? url;
  if (path === '/') return true;
  return EXEMPT_PREFIXES.some((prefix) => path.startsWith(prefix));
}

/**
 * Per-route Redis rate limiter used by locations and support routes.
 */
export function createRateLimitHook(
  redis: Redis,
  options: RouteRateLimitOptions
) {
  return async function rateLimit(
    req: FastifyRequest,
    reply: FastifyReply
  ): Promise<void> {
    const actorKey = req.user?.id ?? req.ip;
    const bucket = Math.floor(Date.now() / (options.windowSeconds * 1000));
    const key = `ratelimit:${options.prefix}:${actorKey}:${bucket}`;

    const count = await redis.incr(key);
    if (count === 1) {
      await redis.expire(key, options.windowSeconds + 5);
    }

    const remaining = Math.max(0, options.limit - count);
    void reply.header('X-RateLimit-Limit', options.limit.toString());
    void reply.header('X-RateLimit-Remaining', remaining.toString());

    if (count > options.limit) {
      void reply.header('Retry-After', options.windowSeconds.toString());
      throw new AppError(
        429,
        'RATE_LIMITED',
        'Too many requests; please slow down'
      );
    }
  };
}

/**
 * Global Redis-backed fixed-window rate limiter hook for Fastify.
 * Fails open if Redis is unavailable so transient cache issues never drop traffic.
 */
export function createGlobalRateLimitHook(
  redis: Redis,
  opts: GlobalRateLimitOptions
) {
  return async function globalRateLimitHook(
    req: FastifyRequest,
    reply: FastifyReply
  ): Promise<void> {
    if (!opts.enabled || isExemptPath(req.url)) return;

    const authHeader = req.headers?.authorization;
    const actorKey =
      typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
        ? `tok:${authHeader.slice(-16)}`
        : `ip:${req.ip || 'unknown'}`;
    const routeGroup = (req.url.split('?')[0] ?? '')
      .split('/')
      .slice(0, 3)
      .join('/');
    const windowId = Math.floor(Date.now() / (opts.windowSeconds * 1000));
    const key = `ratelimit:global:${routeGroup}:${actorKey}:${windowId}`;

    try {
      const count = await redis.incr(key);
      if (count === 1) {
        await redis.expire(key, opts.windowSeconds + 5);
      }

      const remaining = Math.max(0, opts.maxRequests - count);
      void reply.header('X-RateLimit-Limit', opts.maxRequests.toString());
      void reply.header('X-RateLimit-Remaining', remaining.toString());

      if (count > opts.maxRequests) {
        void reply.header('Retry-After', opts.windowSeconds.toString());
        return reply
          .status(429)
          .send(
            formatErrorResponse(
              'RATE_LIMITED',
              'Too many requests, please retry shortly',
              req.id
            )
          );
      }
    } catch {
      // Fail open on Redis errors
    }
  };
}
