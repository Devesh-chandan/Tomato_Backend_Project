import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Redis } from 'ioredis';
import { createAuthenticateHook, requireRole } from '../../platform/auth.js';
import { createRateLimitHook } from '../../platform/rate-limit.js';
import { riderIdParamsSchema, riderLocationBodySchema } from './schemas.js';
import type { LocationsService } from './service.js';

export function registerLocationRoutes(
  app: FastifyInstance,
  locationsService: LocationsService,
  redis: Redis,
  jwtSecret: string
): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const authenticate = createAuthenticateHook(jwtSecret);
  const rateLimit = createRateLimitHook(redis, {
    prefix: 'loc',
    limit: 120,
    windowSeconds: 60,
  });

  r.post(
    '/api/riders/:id/location',
    {
      preHandler: [authenticate, requireRole('rider'), rateLimit],
      schema: {
        tags: ['Locations'],
        summary: 'Ingest rider GPS ping',
        security: [{ bearerAuth: [] }],
        params: riderIdParamsSchema,
        body: riderLocationBodySchema,
        response: {
          204: z.undefined(),
        },
      },
    },
    async (req, reply) => {
      await locationsService.recordPing(
        req.params.id,
        req.user!.id,
        req.body.lat,
        req.body.lng
      );
      return reply.status(204).send();
    }
  );
}
