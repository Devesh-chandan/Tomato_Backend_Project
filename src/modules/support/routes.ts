import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Redis } from 'ioredis';
import { createAuthenticateHook, requireRole } from '../../platform/auth.js';
import { createRateLimitHook } from '../../platform/rate-limit.js';
import { supportAskBodySchema, supportAskResponseSchema } from './schemas.js';
import type { SupportService } from './service.js';

export function registerSupportRoutes(
  app: FastifyInstance,
  supportService: SupportService,
  redis: Redis,
  jwtSecret: string
): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const authenticate = createAuthenticateHook(jwtSecret);
  const rateLimit = createRateLimitHook(redis, {
    prefix: 'support',
    limit: 60,
    windowSeconds: 60,
  });

  r.post(
    '/api/support/ask',
    {
      preHandler: [authenticate, requireRole('customer', 'admin'), rateLimit],
      schema: {
        tags: ['Support'],
        summary: 'Ask AI support about an order',
        security: [{ bearerAuth: [] }],
        body: supportAskBodySchema,
        response: {
          200: supportAskResponseSchema,
        },
      },
    },
    async (req, reply) => {
      const res = await supportService.ask(
        req.body.order_id,
        req.body.question,
        req.user!
      );
      return reply.status(200).send(res);
    }
  );
}
