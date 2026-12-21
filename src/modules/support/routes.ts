import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { createAuthenticateHook, requireRole } from '../../platform/auth.js';
import { supportAskBodySchema, supportAskResponseSchema } from './schemas.js';
import type { SupportService } from './service.js';

export function registerSupportRoutes(
  app: FastifyInstance,
  supportService: SupportService,
  jwtSecret: string
): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const authenticate = createAuthenticateHook(jwtSecret);

  r.post(
    '/api/support/ask',
    {
      preHandler: [authenticate, requireRole('customer', 'admin')],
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
