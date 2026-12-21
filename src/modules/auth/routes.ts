import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import {
  authResponseSchema,
  loginBodySchema,
  registerBodySchema,
} from './schemas.js';
import type { AuthService } from './service.js';

export function registerAuthRoutes(
  app: FastifyInstance,
  authService: AuthService
): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.post(
    '/api/auth/register',
    {
      schema: {
        tags: ['Auth'],
        summary: 'Register a customer, restaurant, or rider',
        body: registerBodySchema,
        response: {
          201: authResponseSchema,
        },
      },
    },
    async (req, reply) => {
      const result = await authService.register(req.body);
      return reply.status(201).send(result);
    }
  );

  r.post(
    '/api/auth/login',
    {
      schema: {
        tags: ['Auth'],
        summary: 'Login and obtain a JWT',
        body: loginBodySchema,
        response: {
          200: authResponseSchema,
        },
      },
    },
    async (req, reply) => {
      const result = await authService.login(req.body);
      return reply.status(200).send(result);
    }
  );
}
