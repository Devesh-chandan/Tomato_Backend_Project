import type { AuthUser } from '../../platform/auth.js';
import type { Database } from '../../platform/db.js';
import { AppError } from '../../platform/errors.js';
import type { LocationsService } from '../locations/service.js';
import type { OrderStatus, PaymentStatus } from '../orders/domain/state-machine.js';
import { computeEta } from '../tracking/domain/eta.js';
import { classifyDelayReason } from './domain/classifier.js';
import { buildTemplateAnswer, verifyAiAnswer } from './domain/verifier.js';
import type { LlmProvider, SupportToolContext } from './llm.js';

export class SupportService {
  constructor(
    private readonly db: Database,
    private readonly locations: LocationsService,
    private readonly llm: LlmProvider
  ) {}

  async ask(orderId: string, question: string, actor: AuthUser) {
    const orderRes = await this.db.query<{
      id: string;
      customer_id: string;
      restaurant_id: string;
      rider_id: string | null;
      status: OrderStatus;
      payment_status: PaymentStatus;
      drop_lat: number | null;
      drop_lng: number | null;
      created_at: Date;
      ready_at: Date | null;
      rest_lat: number;
      rest_lng: number;
      prep_seconds: number;
    }>(
      `SELECT o.*, r.lat AS rest_lat, r.lng AS rest_lng, r.prep_seconds
       FROM orders o
       JOIN restaurants r ON r.id = o.restaurant_id
       WHERE o.id = $1`,
      [orderId]
    );

    const order = orderRes.rows[0];
    if (!order) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
    }

    if (actor.role !== 'admin' && order.customer_id !== actor.id) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'You do not have permission to ask about this order'
      );
    }

    const [eventsRes, offersRes, riderPos, riderOnline] = await Promise.all([
      this.db.query<{
        id: string;
        type: string;
        data: Record<string, unknown>;
        created_at: Date;
      }>(
        'SELECT id, type, data, created_at FROM order_events WHERE order_id = $1 ORDER BY id ASC',
        [orderId]
      ),
      this.db.query<{
        id: string;
        rider_id: string;
        status: string;
        distance_m: number | null;
        round: number;
        created_at: Date;
      }>(
        'SELECT id, rider_id, status, distance_m, round, created_at FROM offers WHERE order_id = $1 ORDER BY created_at ASC',
        [orderId]
      ),
      order.rider_id
        ? this.locations.getRiderPosition(order.rider_id)
        : Promise.resolve(null),
      order.rider_id
        ? this.locations.isRiderFresh(order.rider_id)
        : Promise.resolve(false),
    ]);

    const expiredOfferCount = offersRes.rows.filter(
      (o) => o.status === 'EXPIRED'
    ).length;
    const noRiderCount = eventsRes.rows.filter(
      (e) => e.type === 'NO_RIDER'
    ).length;

    const eta = computeEta({
      status: order.status,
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
      rider: riderPos
        ? {
            lat: riderPos.lat,
            lng: riderPos.lng,
            speedMps: riderPos.speedMps,
          }
        : null,
    });

    const delayReason = classifyDelayReason({
      status: order.status,
      paymentStatus: order.payment_status,
      createdAt: order.created_at,
      readyAt: order.ready_at,
      prepSeconds: order.prep_seconds,
      riderId: order.rider_id,
      riderOnline,
      expiredOfferCount,
      noRiderCount,
    });

    const facts = {
      order_id: order.id,
      status: order.status,
      payment_status: order.payment_status,
      delay_reason: delayReason,
      eta_seconds: eta.eta_seconds,
      eta_at: eta.eta_at,
      rider_assigned: order.rider_id !== null,
      rider_online: riderOnline,
      expired_offers: expiredOfferCount,
    };

    const tools: SupportToolContext = {
      get_order: () =>
        Promise.resolve({
          id: order.id,
          status: order.status,
          payment_status: order.payment_status,
          created_at: order.created_at.toISOString(),
          ready_at: order.ready_at?.toISOString() ?? null,
          eta_seconds: eta.eta_seconds,
          delay_reason: delayReason,
        }),
      get_timeline: () =>
        Promise.resolve(
          eventsRes.rows.map((e) => ({
            id: Number(e.id),
            type: e.type,
            data: e.data,
            created_at: e.created_at.toISOString(),
          }))
        ),
      get_rider_position: () =>
        Promise.resolve(
          riderPos
            ? {
                lat: riderPos.lat,
                lng: riderPos.lng,
                speed_mps: riderPos.speedMps,
                online: riderOnline,
              }
            : null
        ),
      get_dispatch_attempts: () =>
        Promise.resolve(
          offersRes.rows.map((o) => ({
            offer_id: o.id,
            status: o.status,
            distance_m: o.distance_m,
            round: o.round,
          }))
        ),
    };

    let answer: string | null = null;
    try {
      answer = await this.llm.answerQuestion(question, tools);
    } catch {
      answer = null;
    }

    if (!answer || !verifyAiAnswer(answer, order.status)) {
      answer = buildTemplateAnswer({
        order_id: order.id,
        status: order.status,
        delay_reason: delayReason,
        eta_seconds: eta.eta_seconds,
      });
    }

    return {
      answer,
      status: order.status,
      delay_reason: delayReason,
      eta_seconds: eta.eta_seconds,
      facts,
    };
  }
}
