import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { createAuthenticateHook, requireRole } from '../../platform/auth.js';
import { riderIdParamsSchema, riderLocationBodySchema } from './schemas.js';
import type { LocationsService } from './service.js';

export function registerLocationRoutes(
  app: FastifyInstance,
  locationsService: LocationsService,
  jwtSecret: string
): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const authenticate = createAuthenticateHook(jwtSecret);

  r.post(
    '/api/riders/:id/location',
    {
      preHandler: [authenticate, requireRole('rider')],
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
