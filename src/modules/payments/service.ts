import type { Database } from '../../platform/db.js';
import { AppError } from '../../platform/errors.js';
import {
  computeWebhookSignature,
  verifyWebhookSignature,
} from './domain/signature.js';
import { PaymentsRepository } from './repository.js';
import { paymentWebhookBodySchema } from './schemas.js';

export class PaymentsService {
  private readonly repo: PaymentsRepository;

  constructor(
    private readonly db: Database,
    private readonly webhookSecret: string
  ) {
    this.repo = new PaymentsRepository(db);
  }

  async handleWebhook(
    signatureHeader: string | undefined,
    rawBody: Buffer
  ): Promise<{ received: true; duplicate: boolean }> {
    const sigCheck = verifyWebhookSignature(
      signatureHeader,
      rawBody,
      this.webhookSecret
    );
    if (!sigCheck.valid) {
      throw new AppError(sigCheck.statusCode, sigCheck.code, sigCheck.message);
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new AppError(400, 'INVALID_JSON', 'Webhook body is not valid JSON');
    }

    const parsed = paymentWebhookBodySchema.safeParse(parsedJson);
    if (!parsed.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Invalid webhook payload',
        parsed.error.issues
      );
    }

    const event = parsed.data;

    return this.db.withTransaction(async (client) => {
      const claimed = await this.repo.claimWebhookEvent(client, event.id);
      if (!claimed) {
        return { received: true, duplicate: true };
      }

      const order = await this.repo.findOrderForUpdate(
        client,
        event.data.order_id
      );
      if (!order) {
        throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
      }

      if (Number(order.total) !== event.data.amount) {
        throw new AppError(
          422,
          'AMOUNT_MISMATCH',
          `Expected payment amount ${order.total}, got ${event.data.amount}`
        );
      }

      const nextPaymentStatus =
        order.status === 'CANCELLED' ? 'REFUND_REQUIRED' : 'PAID';

      await this.repo.updateOrderPaymentStatus(
        client,
        order.id,
        nextPaymentStatus
      );
      await this.repo.insertPaymentEvent(
        client,
        order.id,
        nextPaymentStatus === 'REFUND_REQUIRED'
          ? 'PAYMENT_REFUND_REQUIRED'
          : 'PAYMENT_SUCCEEDED',
        {
          event_id: event.id,
          amount: event.data.amount,
          payment_status: nextPaymentStatus,
        }
      );

      return { received: true, duplicate: false };
    });
  }

  async mockPay(
    orderId: string,
    customerId: string
  ): Promise<{ accepted: true; event_id: string; order_id: string }> {
    const order = await this.repo.findOrderOwner(orderId);
    if (!order) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
    }
    if (order.customer_id !== customerId) {
      throw new AppError(403, 'FORBIDDEN', 'You do not own this order');
    }

    const eventId = `evt_mock_${crypto.randomUUID()}`;
    const payload = JSON.stringify({
      id: eventId,
      type: 'payment.succeeded',
      data: {
        order_id: order.id,
        amount: Number(order.total),
      },
    });
    const timestampSec = Math.floor(Date.now() / 1000);
    const sig = computeWebhookSignature(
      this.webhookSecret,
      timestampSec,
      payload
    );

    await this.handleWebhook(
      `t=${timestampSec},v1=${sig}`,
      Buffer.from(payload, 'utf8')
    );

    return {
      accepted: true,
      event_id: eventId,
      order_id: order.id,
    };
  }
}
