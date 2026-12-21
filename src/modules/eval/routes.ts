import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { signAccessToken } from '../../platform/auth.js';
import { evalActorsBodySchema, evalActorsResponseSchema } from './schemas.js';
import type { EvalService } from './service.js';

export function registerEvalRoutes(
  app: FastifyInstance,
  evalService: EvalService,
  jwtSecret: string
): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.post(
    '/api/eval/actors',
    {
      schema: {
        tags: ['Eval'],
        summary: 'Seed test riders, restaurants, and customers (eval only)',
        body: evalActorsBodySchema,
        response: {
          200: evalActorsResponseSchema,
        },
      },
    },
    async (req, reply) => {
      const result = await evalService.createActors(req.body);
      return reply.status(200).send(result);
    }
  );

  r.post(
    '/api/eval/admin-token',
    {
      schema: {
        tags: ['Eval'],
        summary: 'Issue an admin JWT for local ops/eval inspection',
        response: {
          200: z.object({ token: z.string() }),
        },
      },
    },
    async (_req, reply) => {
      const token = await signAccessToken(
        { id: crypto.randomUUID(), role: 'admin' },
        jwtSecret
      );
      return reply.status(200).send({ token });
    }
  );
}
