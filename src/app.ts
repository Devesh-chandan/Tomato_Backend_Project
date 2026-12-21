import Fastify, { type FastifyInstance } from 'fastify';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Redis } from 'ioredis';
import type { Env } from './config/env.js';
import type { Database } from './platform/db.js';
import { checkRedisHealth } from './platform/redis.js';
import { AppError, formatErrorResponse } from './platform/errors.js';
import { buildLoggerOptions } from './platform/logger.js';
import { AuthService } from './modules/auth/service.js';
import { registerAuthRoutes } from './modules/auth/routes.js';
import { EvalService } from './modules/eval/service.js';
import { registerEvalRoutes } from './modules/eval/routes.js';
import { OrdersService } from './modules/orders/service.js';
import { registerOrderRoutes } from './modules/orders/routes.js';
import { PaymentsService } from './modules/payments/service.js';
import { registerPaymentRoutes } from './modules/payments/routes.js';
import { LocationsService } from './modules/locations/service.js';
import { registerLocationRoutes } from './modules/locations/routes.js';
import { DispatchService } from './modules/dispatch/service.js';
import { registerDispatchRoutes } from './modules/dispatch/routes.js';
import { OpsService } from './modules/ops/service.js';
import { registerOpsRoutes } from './modules/ops/routes.js';
import { TrackingService } from './modules/tracking/service.js';
import { registerTrackingRoutes } from './modules/tracking/routes.js';
import { GeminiLlmProvider } from './modules/support/llm.js';
import { SupportService } from './modules/support/service.js';
import { registerSupportRoutes } from './modules/support/routes.js';
import { DispatchQueue } from './platform/queue.js';
import { createGlobalRateLimitHook } from './platform/rate-limit.js';
import { registerWebStaticRoutes } from './platform/static.js';

export interface AppDependencies {
  env: Env;
  db: Database;
  redis: Redis;
  queue?: DispatchQueue;
}

export async function buildApp(deps: AppDependencies): Promise<FastifyInstance> {
  const app = Fastify({
    logger: buildLoggerOptions(deps.env),
    genReqId: (req) => {
      const headerId = req.headers['x-request-id'];
      if (typeof headerId === 'string' && headerId.length > 0) {
        return headerId;
      }
      return crypto.randomUUID();
    },
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  // Baseline HTTP security headers
  app.addHook('onSend', async (_req, reply) => {
    void reply.header('X-Content-Type-Options', 'nosniff');
    void reply.header('X-Frame-Options', 'DENY');
    void reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  });

  // Redis-backed fixed-window rate limiter
  app.addHook(
    'onRequest',
    createGlobalRateLimitHook(deps.redis, {
      enabled: deps.env.RATE_LIMIT_ENABLED,
      maxRequests: deps.env.RATE_LIMIT_MAX,
      windowSeconds: deps.env.RATE_LIMIT_WINDOW_S,
    })
  );

  await app.register(swagger, {
    openapi: {
      info: {
        title: 'Tomato Delivery & Dispatch API',
        version: '1.0.0',
        description:
          'Real-time food delivery dispatch backend with Postgres-backed safety invariants.',
      },
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
            bearerFormat: 'JWT',
          },
        },
      },
    },
    transform: jsonSchemaTransform,
  });

  await app.register(swaggerUi, {
    routePrefix: '/docs',
  });

  app.setErrorHandler((err, req, reply) => {
    const requestId = req.id;
    if (err instanceof AppError) {
      return reply
        .status(err.statusCode)
        .send(formatErrorResponse(err.code, err.message, requestId, err.details));
    }

    const fastifyErr = err as {
      validation?: unknown;
      statusCode?: number;
      code?: string;
      message?: string;
    };

    if (fastifyErr.validation) {
      return reply
        .status(400)
        .send(
          formatErrorResponse(
            'VALIDATION_ERROR',
            'Request validation failed',
            requestId,
            fastifyErr.validation
          )
        );
    }

    const statusCode = fastifyErr.statusCode ?? 500;
    if (statusCode >= 500) {
      req.log.error({ err }, 'Unhandled internal error');
      return reply
        .status(500)
        .send(
          formatErrorResponse(
            'INTERNAL_ERROR',
            'An unexpected error occurred',
            requestId
          )
        );
    }

    return reply
      .status(statusCode)
      .send(
        formatErrorResponse(
          fastifyErr.code ?? 'REQUEST_ERROR',
          fastifyErr.message ?? 'Request failed',
          requestId
        )
      );
  });

  app.setNotFoundHandler((req, reply) => {
    return reply
      .status(404)
      .send(
        formatErrorResponse(
          'NOT_FOUND',
          `Route ${req.method} ${req.url} not found`,
          req.id
        )
      );
  });

  app.get(
    '/health',
    {
      schema: {
        tags: ['System'],
        summary: 'Health check',
        response: {
          200: z.object({
            status: z.literal('ok'),
            postgres: z.literal('ok'),
            redis: z.literal('ok'),
          }),
          503: z.object({
            status: z.literal('degraded'),
            postgres: z.enum(['ok', 'down']),
            redis: z.enum(['ok', 'down']),
          }),
        },
      },
    },
    async (_req, reply) => {
      const [pgOk, redisOk] = await Promise.all([
        deps.db.healthCheck(),
        checkRedisHealth(deps.redis),
      ]);

      if (!pgOk || !redisOk) {
        return reply.status(503).send({
          status: 'degraded',
          postgres: pgOk ? 'ok' : 'down',
          redis: redisOk ? 'ok' : 'down',
        });
      }

      return reply.status(200).send({
        status: 'ok',
        postgres: 'ok',
        redis: 'ok',
      });
    }
  );

  const authService = new AuthService(deps.db, deps.env.JWT_SECRET);
  registerAuthRoutes(app, authService);

  if (deps.env.EVAL_HOOKS_ENABLED) {
    const evalService = new EvalService(
      deps.db,
      deps.redis,
      deps.env.JWT_SECRET
    );
    registerEvalRoutes(app, evalService, deps.env.JWT_SECRET);
  }

  const queue = deps.queue ?? new DispatchQueue(deps.redis);
  const locationsService = new LocationsService(
    deps.db,
    deps.redis,
    deps.env.RIDER_STALE_S
  );
  const dispatchService = new DispatchService(
    deps.db,
    deps.redis,
    locationsService,
    queue,
    deps.env
  );

  const ordersService = new OrdersService(deps.db, {
    onOrderReady: async (orderId) => {
      await queue.enqueueDispatch(orderId);
    },
    onOrderEvent: async (orderId, eventId, type, data) => {
      await deps.redis.publish(
        `order:${orderId}`,
        JSON.stringify({ id: eventId.toString(), type, data })
      );
    },
  });
  registerOrderRoutes(app, ordersService, deps.env.JWT_SECRET);

  const paymentsService = new PaymentsService(
    deps.db,
    deps.env.PAYMENT_WEBHOOK_SECRET
  );
  registerPaymentRoutes(app, paymentsService, deps.env.JWT_SECRET);

  registerLocationRoutes(
    app,
    locationsService,
    deps.redis,
    deps.env.JWT_SECRET
  );
  registerDispatchRoutes(app, dispatchService, deps.env.JWT_SECRET);

  const opsService = new OpsService(deps.db, locationsService);
  registerOpsRoutes(app, opsService, deps.env.JWT_SECRET);

  // Prometheus-compatible metrics endpoint (free, zero external dependencies)
  app.get('/metrics', async (_req, reply) => {
    const [pgOk, redisOk, overview] = await Promise.all([
      deps.db.healthCheck(),
      checkRedisHealth(deps.redis),
      opsService.getOverview().catch(() => null),
    ]);

    const activeOrders = overview
      ? overview.orders.filter(
          (o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED'
        ).length
      : 0;
    const deliveredOrders = overview
      ? overview.orders.filter((o) => o.status === 'DELIVERED').length
      : 0;
    const onlineRiders = overview
      ? overview.riders.filter((r) => r.online).length
      : 0;
    const violations = overview?.invariants.total_violations ?? 0;

    const lines = [
      '# HELP tomato_postgres_up PostgreSQL connectivity (1=up, 0=down)',
      '# TYPE tomato_postgres_up gauge',
      `tomato_postgres_up ${pgOk ? 1 : 0}`,
      '# HELP tomato_redis_up Redis connectivity (1=up, 0=down)',
      '# TYPE tomato_redis_up gauge',
      `tomato_redis_up ${redisOk ? 1 : 0}`,
      '# HELP tomato_orders_active Current non-terminal orders',
      '# TYPE tomato_orders_active gauge',
      `tomato_orders_active ${activeOrders}`,
      '# HELP tomato_orders_delivered Delivered orders in overview',
      '# TYPE tomato_orders_delivered gauge',
      `tomato_orders_delivered ${deliveredOrders}`,
      '# HELP tomato_riders_online Fresh online riders',
      '# TYPE tomato_riders_online gauge',
      `tomato_riders_online ${onlineRiders}`,
      '# HELP tomato_invariant_violations_total Total safety invariant violations',
      '# TYPE tomato_invariant_violations_total gauge',
      `tomato_invariant_violations_total ${violations}`,
    ];

    return reply
      .header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
      .send(`${lines.join('\n')}\n`);
  });

  const trackingService = new TrackingService(deps.db, locationsService);
  registerTrackingRoutes(
    app,
    trackingService,
    deps.redis,
    deps.env.JWT_SECRET
  );

  const llmProvider = new GeminiLlmProvider(
    deps.env.GEMINI_API_KEY,
    deps.env.GEMINI_MODEL
  );
  const supportService = new SupportService(
    deps.db,
    locationsService,
    llmProvider
  );
  registerSupportRoutes(app, supportService, deps.redis, deps.env.JWT_SECRET);

  await registerWebStaticRoutes(app);

  return app;
}
