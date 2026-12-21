import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { createAuthenticateHook, requireRole } from '../../platform/auth.js';
import {
  createOrderBodySchema,
  orderIdParamsSchema,
  orderResponseSchema,
  updateOrderStatusBodySchema,
} from './schemas.js';
import type { OrdersService } from './service.js';

export function registerOrderRoutes(
  app: FastifyInstance,
  ordersService: OrdersService,
  jwtSecret: string
): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const authenticate = createAuthenticateHook(jwtSecret);

  r.post(
    '/api/orders',
    {
      preHandler: [authenticate, requireRole('customer')],
      schema: {
        tags: ['Orders'],
        summary: 'Create an order idempotently',
        security: [{ bearerAuth: [] }],
        body: createOrderBodySchema,
        response: {
          201: orderResponseSchema,
        },
      },
    },
    async (req, reply) => {
      const rawKey = req.headers['idempotency-key'];
      const idempotencyKey = typeof rawKey === 'string' ? rawKey : undefined;
      const result = await ordersService.createOrder(
        req.user!.id,
        idempotencyKey,
        req.body
      );
      return reply.status(201).send(result.order);
    }
  );

  r.get(
    '/api/orders/:id',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Orders'],
        summary: 'Get order details',
        security: [{ bearerAuth: [] }],
        params: orderIdParamsSchema,
        response: {
          200: orderResponseSchema,
        },
      },
    },
    async (req, reply) => {
      const order = await ordersService.getOrder(req.params.id, req.user!);
      return reply.status(200).send(order);
    }
  );

  r.post(
    '/api/orders/:id/status',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Orders'],
        summary: 'Transition order status',
        security: [{ bearerAuth: [] }],
        params: orderIdParamsSchema,
        body: updateOrderStatusBodySchema,
        response: {
          200: orderResponseSchema,
        },
      },
    },
    async (req, reply) => {
      const order = await ordersService.updateStatus(
        req.params.id,
        req.body.status,
        req.user!
      );
      return reply.status(200).send(order);
    }
  );
}
