import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { evalActorsBodySchema, evalActorsResponseSchema } from './schemas.js';
import type { EvalService } from './service.js';

export function registerEvalRoutes(
  app: FastifyInstance,
  evalService: EvalService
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
}
