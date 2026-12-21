import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { createAuthenticateHook, requireRole } from '../../platform/auth.js';
import {
  delaysResponseSchema,
  invariantsResponseSchema,
  timelineParamsSchema,
  timelineResponseSchema,
} from './schemas.js';
import type { OpsService } from './service.js';

export function registerOpsRoutes(
  app: FastifyInstance,
  opsService: OpsService,
  jwtSecret: string
): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const authenticate = createAuthenticateHook(jwtSecret);

  r.get(
    '/api/ops/invariants',
    {
      preHandler: [authenticate, requireRole('admin')],
      schema: {
        tags: ['Ops'],
        summary: 'Audit live dispatch safety invariants',
        security: [{ bearerAuth: [] }],
        response: {
          200: invariantsResponseSchema,
        },
      },
    },
    async (_req, reply) => {
      const result = await opsService.getInvariants();
      return reply.status(200).send(result);
    }
  );

  r.get(
    '/api/ops/orders/:id/timeline',
    {
      preHandler: [authenticate, requireRole('admin')],
      schema: {
        tags: ['Ops'],
        summary: 'Get full dispatch and order event timeline',
        security: [{ bearerAuth: [] }],
        params: timelineParamsSchema,
        response: {
          200: timelineResponseSchema,
        },
      },
    },
    async (req, reply) => {
      const result = await opsService.getOrderTimeline(req.params.id);
      return reply.status(200).send(result);
    }
  );

  r.get(
    '/api/ops/delays',
    {
      preHandler: [authenticate, requireRole('admin')],
      schema: {
        tags: ['Ops'],
        summary: 'List active orders with classified delay reasons',
        security: [{ bearerAuth: [] }],
        response: {
          200: delaysResponseSchema,
        },
      },
    },
    async (_req, reply) => {
      const result = await opsService.getDelays();
      return reply.status(200).send(result);
    }
  );

  r.get(
    '/api/ops/overview',
    {
      preHandler: [authenticate, requireRole('admin')],
      schema: {
        tags: ['Ops'],
        summary: 'Get live fleet, orders, webhooks, and invariant snapshot',
        security: [{ bearerAuth: [] }],
      },
    },
    async (_req, reply) => {
      const result = await opsService.getOverview();
      return reply.status(200).send(result);
    }
  );
}
