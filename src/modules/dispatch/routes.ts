import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { createAuthenticateHook, requireRole } from '../../platform/auth.js';
import {
  acceptOfferParamsSchema,
  acceptOfferResponseSchema,
  riderOffersParamsSchema,
  riderOffersResponseSchema,
} from './schemas.js';
import type { DispatchService } from './service.js';

export function registerDispatchRoutes(
  app: FastifyInstance,
  dispatchService: DispatchService,
  jwtSecret: string
): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const authenticate = createAuthenticateHook(jwtSecret);

  r.get(
    '/api/riders/:id/offers',
    {
      preHandler: [authenticate, requireRole('rider')],
      schema: {
        tags: ['Dispatch'],
        summary: 'List pending offers for a rider',
        security: [{ bearerAuth: [] }],
        params: riderOffersParamsSchema,
        response: {
          200: riderOffersResponseSchema,
        },
      },
    },
    async (req, reply) => {
      const res = await dispatchService.listRiderOffers(
        req.params.id,
        req.user!.id
      );
      return reply.status(200).send(res);
    }
  );

  r.post(
    '/api/riders/:id/offers/:offerId/accept',
    {
      preHandler: [authenticate, requireRole('rider')],
      schema: {
        tags: ['Dispatch'],
        summary: 'Accept a dispatch offer',
        security: [{ bearerAuth: [] }],
        params: acceptOfferParamsSchema,
        response: {
          200: acceptOfferResponseSchema,
        },
      },
    },
    async (req, reply) => {
      const res = await dispatchService.acceptOffer(
        req.params.id,
        req.params.offerId,
        req.user!.id
      );
      return reply.status(200).send(res);
    }
  );
}
