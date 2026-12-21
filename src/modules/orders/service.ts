import { createHash } from 'node:crypto';
import type { Database } from '../../platform/db.js';
import type { AuthUser } from '../../platform/auth.js';
import { AppError } from '../../platform/errors.js';
import { canTransition, type OrderStatus } from './domain/state-machine.js';
import { OrdersRepository, type OrderRow } from './repository.js';
import type { CreateOrderBody, OrderResponse } from './schemas.js';

function mapOrderRow(row: OrderRow): OrderResponse {
  return {
    id: row.id,
    customer_id: row.customer_id,
    restaurant_id: row.restaurant_id,
    rider_id: row.rider_id,
    status: row.status,
    payment_status: row.payment_status,
    total: Number(row.total),
    items: row.items,
    drop_lat: row.drop_lat,
    drop_lng: row.drop_lng,
    created_at: row.created_at.toISOString(),
    ready_at: row.ready_at ? row.ready_at.toISOString() : null,
  };
}

function hashOrderRequest(body: CreateOrderBody): string {
  return createHash('sha256').update(JSON.stringify(body)).digest('hex');
}

export interface OrderLifecycleHooks {
  onOrderReady?: (orderId: string) => Promise<void>;
  onSlotReleased?: () => Promise<void>;
  onOrderEvent?: (orderId: string, eventId: number, type: string, data: Record<string, unknown>) => Promise<void>;
}

export class OrdersService {
  private readonly repo: OrdersRepository;

  constructor(
    private readonly db: Database,
    private readonly hooks: OrderLifecycleHooks = {}
  ) {
    this.repo = new OrdersRepository(db);
  }

  async createOrder(
    customerId: string,
    idempotencyKey: string | undefined,
    body: CreateOrderBody
  ): Promise<{ statusCode: number; order: OrderResponse }> {
    if (!idempotencyKey || idempotencyKey.trim().length === 0) {
      throw new AppError(
        400,
        'MISSING_IDEMPOTENCY_KEY',
        'Idempotency-Key header is required'
      );
    }

    const key = idempotencyKey.trim();
    const requestHash = hashOrderRequest(body);

    const result = await this.db.withTransaction(async (client) => {
      const { claimed } = await this.repo.claimIdempotencyKey(
        client,
        customerId,
        key,
        requestHash
      );

      if (!claimed) {
        const existing = await this.repo.getIdempotencyKey(
          client,
          customerId,
          key
        );
        if (!existing) {
          throw new AppError(500, 'IDEMPOTENCY_ERROR', 'Failed to read idempotency record');
        }
        if (existing.request_hash !== requestHash) {
          throw new AppError(
            422,
            'IDEMPOTENCY_KEY_REUSED',
            'Idempotency-Key was already used with a different request payload'
          );
        }
        return {
          statusCode: existing.status_code ?? 201,
          order: existing.response as OrderResponse,
        };
      }

      const restaurantOk = await this.repo.restaurantExists(
        client,
        body.restaurant_id
      );
      if (!restaurantOk) {
        throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'Restaurant not found');
      }

      const total = body.items.reduce(
        (acc, item) => acc + item.qty * item.price,
        0
      );
      const orderId = crypto.randomUUID();
      const row = await this.repo.insertOrder(client, {
        id: orderId,
        customerId,
        restaurantId: body.restaurant_id,
        total,
        items: body.items,
        dropLat: body.delivery?.lat ?? null,
        dropLng: body.delivery?.lng ?? null,
      });

      const response = mapOrderRow(row);
      await this.repo.insertOrderEvent(client, orderId, 'ORDER_PLACED', {
        status: 'PLACED',
        total,
      });
      await this.repo.completeIdempotencyKey(
        client,
        customerId,
        key,
        orderId,
        201,
        response
      );

      return { statusCode: 201, order: response };
    });

    return result;
  }

  async getOrder(orderId: string, actor: AuthUser): Promise<OrderResponse> {
    const row = await this.repo.findById(orderId);
    if (!row) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
    }

    const isAllowed =
      actor.role === 'admin' ||
      (actor.role === 'customer' && row.customer_id === actor.id) ||
      (actor.role === 'restaurant' && row.restaurant_id === actor.id) ||
      (actor.role === 'rider' && row.rider_id === actor.id);

    if (!isAllowed) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have access to this order');
    }

    return mapOrderRow(row);
  }

  async updateStatus(
    orderId: string,
    targetStatus: OrderStatus,
    actor: AuthUser
  ): Promise<OrderResponse> {
    const txResult = await this.db.withTransaction(async (client) => {
      const order = await this.repo.findByIdForUpdate(client, orderId);
      if (!order) {
        throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
      }

      const isOwner =
        (actor.role === 'customer' && order.customer_id === actor.id) ||
        (actor.role === 'restaurant' && order.restaurant_id === actor.id) ||
        (actor.role === 'rider' && order.rider_id === actor.id);

      const transition = canTransition({
        from: order.status,
        to: targetStatus,
        actorRole: actor.role,
        isOwner,
        paymentStatus: order.payment_status,
        hasAssignedRider: order.rider_id !== null,
      });

      if (!transition.allowed) {
        throw new AppError(
          transition.statusCode,
          transition.code,
          transition.message
        );
      }

      let nextPaymentStatus = order.payment_status;
      let slotReleased = false;

      if (targetStatus === 'CANCELLED') {
        if (order.payment_status === 'PAID') {
          nextPaymentStatus = 'REFUND_REQUIRED';
        }
        const releasedRider = await this.repo.cancelActiveOfferAndReleaseSlot(
          client,
          orderId
        );
        slotReleased = releasedRider !== null;
      } else if (targetStatus === 'DELIVERED' && order.rider_id) {
        await this.repo.releaseRiderSlotOnDelivery(client, order.rider_id);
        slotReleased = true;
      }

      const updated = await this.repo.updateOrderStatus(client, {
        orderId,
        status: targetStatus,
        paymentStatus: nextPaymentStatus,
        setReadyAt: targetStatus === 'READY',
      });

      const eventType = `ORDER_${targetStatus}`;
      const eventData = {
        from: order.status,
        to: targetStatus,
        actor_id: actor.id,
        actor_role: actor.role,
      };
      const eventId = await this.repo.insertOrderEvent(
        client,
        orderId,
        eventType,
        eventData
      );

      return {
        order: mapOrderRow(updated),
        eventId,
        eventType,
        eventData,
        slotReleased,
      };
    });

    if (this.hooks.onOrderEvent) {
      await this.hooks.onOrderEvent(
        orderId,
        txResult.eventId,
        txResult.eventType,
        txResult.eventData
      );
    }
    if (targetStatus === 'READY' && this.hooks.onOrderReady) {
      await this.hooks.onOrderReady(orderId);
    }
    if (txResult.slotReleased && this.hooks.onSlotReleased) {
      await this.hooks.onSlotReleased();
    }

    return txResult.order;
  }
}
