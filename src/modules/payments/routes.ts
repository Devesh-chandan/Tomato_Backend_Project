import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { createAuthenticateHook, requireRole } from '../../platform/auth.js';
import {
  mockPayBodySchema,
  mockPayResponseSchema,
  paymentWebhookBodySchema,
  paymentWebhookResponseSchema,
} from './schemas.js';
import type { PaymentsService } from './service.js';

export function registerPaymentRoutes(
  app: FastifyInstance,
  paymentsService: PaymentsService,
  jwtSecret: string
): void {
  const authenticate = createAuthenticateHook(jwtSecret);

  // Encapsulate webhook route so rawBody is preserved before JSON parsing
  void app.register((webhookApp, _opts, done) => {
    webhookApp.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer' },
      (_req, body, parserDone) => {
        parserDone(null, body);
      }
    );

    const r = webhookApp.withTypeProvider<ZodTypeProvider>();
    r.post(
      '/api/payments/webhook',
      {
        schema: {
          tags: ['Payments'],
          summary: 'Signed payment webhook',
          // Documented in OpenAPI without letting Fastify pre-parse and lose raw bytes
          body: paymentWebhookBodySchema,
          response: {
            200: paymentWebhookResponseSchema,
          },
        },
        validatorCompiler: () => (data: unknown) => ({ value: data }),
      },
      async (req, reply) => {
        const rawSig = req.headers['x-signature'];
        const sigHeader = typeof rawSig === 'string' ? rawSig : undefined;
        const rawBody = Buffer.isBuffer(req.body)
          ? req.body
          : Buffer.from(JSON.stringify(req.body ?? {}));

        const result = await paymentsService.handleWebhook(sigHeader, rawBody);
        return reply.status(200).send(result);
      }
    );
    done();
  });

  const r = app.withTypeProvider<ZodTypeProvider>();
  r.post(
    '/api/payments/mock/pay',
    {
      preHandler: [authenticate, requireRole('customer')],
      schema: {
        tags: ['Payments'],
        summary: 'Mock payment trigger for testing',
        security: [{ bearerAuth: [] }],
        body: mockPayBodySchema,
        response: {
          202: mockPayResponseSchema,
        },
      },
    },
    async (req, reply) => {
      const result = await paymentsService.mockPay(
        req.body.order_id,
        req.user!.id
      );
      return reply.status(202).send(result);
    }
  );
}
