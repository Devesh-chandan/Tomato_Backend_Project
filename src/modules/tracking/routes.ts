import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Redis } from 'ioredis';
import { createAuthenticateHook } from '../../platform/auth.js';
import { orderIdParamsSchema } from '../orders/schemas.js';
import { computeEta } from './domain/eta.js';
import type { TrackingService } from './service.js';

function writeSseEvent(
  write: (chunk: string) => void,
  event: string,
  data: unknown,
  id?: string
): void {
  if (id) {
    write(`id: ${id}\n`);
  }
  write(`event: ${event}\n`);
  write(`data: ${JSON.stringify(data)}\n\n`);
}

export function registerTrackingRoutes(
  app: FastifyInstance,
  trackingService: TrackingService,
  redis: Redis,
  jwtSecret: string
): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const authenticate = createAuthenticateHook(jwtSecret, {
    allowQueryToken: true,
  });

  r.get(
    '/api/orders/:id/track',
    {
      preHandler: [authenticate],
      schema: {
        tags: ['Tracking'],
        summary: 'Subscribe to live order tracking via SSE',
        security: [{ bearerAuth: [] }],
        params: orderIdParamsSchema,
      },
    },
    async (req, reply) => {
      const order = await trackingService.authorizeAndGetOrder(
        req.params.id,
        req.user!
      );

      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });

      const write = (chunk: string) => {
        if (!reply.raw.writableEnded) {
          reply.raw.write(chunk);
        }
      };

      // Subscribe BEFORE reading snapshot so no update falls in the gap
      const sub = redis.duplicate();
      const channel = `order:${order.id}`;
      const seenEventIds = new Set<string>();
      let lastLocationSentMs = 0;
      let currentStatus = order.status;
      let closed = false;

      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeatTimer);
        void sub.unsubscribe(channel).finally(() => sub.quit());
        if (!reply.raw.writableEnded) {
          reply.raw.end();
        }
      };

      const heartbeatTimer = setInterval(() => {
        write(': heartbeat\n\n');
      }, 15000);

      req.raw.on('close', cleanup);

      await sub.subscribe(channel);

      sub.on('message', (_chan, rawMsg) => {
        if (closed) return;
        try {
          const msg = JSON.parse(rawMsg) as {
            id?: string;
            type: string;
            data: Record<string, unknown>;
          };

          if (msg.id) {
            if (seenEventIds.has(msg.id)) return;
            seenEventIds.add(msg.id);
          }

          if (msg.type === 'rider_location') {
            const now = Date.now();
            if (now - lastLocationSentMs < 1000) {
              return;
            }
            lastLocationSentMs = now;
            writeSseEvent(write, 'rider_location', msg.data);

            const lat = Number(msg.data.lat);
            const lng = Number(msg.data.lng);
            const speedMps = Number(msg.data.speed_mps ?? 5);
            const eta = computeEta({
              status: currentStatus,
              createdAt: order.created_at,
              restaurant: {
                lat: order.rest_lat,
                lng: order.rest_lng,
                prepSeconds: order.prep_seconds,
              },
              drop:
                order.drop_lat !== null && order.drop_lng !== null
                  ? { lat: order.drop_lat, lng: order.drop_lng }
                  : null,
              rider: { lat, lng, speedMps },
            });
            writeSseEvent(write, 'eta', eta);
            return;
          }

          if (msg.type === 'RIDER_ASSIGNED') {
            writeSseEvent(write, 'rider_assigned', msg.data, msg.id);
            return;
          }

          if (msg.type.startsWith('ORDER_')) {
            const nextStatus = msg.type.replace('ORDER_', '') as typeof currentStatus;
            currentStatus = nextStatus;
            writeSseEvent(
              write,
              'status',
              { status: nextStatus, ...msg.data },
              msg.id
            );
            if (nextStatus === 'DELIVERED' || nextStatus === 'CANCELLED') {
              cleanup();
            }
            return;
          }

          writeSseEvent(write, msg.type.toLowerCase(), msg.data, msg.id);
        } catch {
          // Ignore malformed pub/sub messages
        }
      });

      const snapshot = await trackingService.buildSnapshot(order);
      writeSseEvent(write, 'snapshot', snapshot);

      const rawLastId = req.headers['last-event-id'];
      if (typeof rawLastId === 'string' && /^\d+$/.test(rawLastId)) {
        const missed = await trackingService.getEventsAfter(
          order.id,
          Number(rawLastId)
        );
        for (const ev of missed) {
          if (seenEventIds.has(ev.id)) continue;
          seenEventIds.add(ev.id);
          writeSseEvent(write, ev.type.toLowerCase(), ev.data, ev.id);
        }
      }

      if (order.status === 'DELIVERED' || order.status === 'CANCELLED') {
        cleanup();
      }
    }
  );
}
