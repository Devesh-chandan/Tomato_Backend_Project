import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { AppError } from './errors.js';

export function createRateLimitHook(
  redis: Redis,
  options: { prefix: string; limit: number; windowSeconds: number }
) {
  return async function rateLimit(
    req: FastifyRequest,
    _reply: FastifyReply
  ): Promise<void> {
    const actorKey = req.user?.id ?? req.ip;
    const bucket = Math.floor(Date.now() / (options.windowSeconds * 1000));
    const key = `ratelimit:${options.prefix}:${actorKey}:${bucket}`;

    const count = await redis.incr(key);
    if (count === 1) {
      await redis.expire(key, options.windowSeconds + 5);
    }

    if (count > options.limit) {
      throw new AppError(
        429,
        'RATE_LIMITED',
        'Too many requests; please slow down'
      );
    }
  };
}
