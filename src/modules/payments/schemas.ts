import { z } from 'zod';

export const paymentWebhookBodySchema = z.object({
  id: z.string().min(1),
  type: z.literal('payment.succeeded'),
  data: z.object({
    order_id: z.string().uuid(),
    amount: z.number().int().nonnegative(),
  }),
});

export const paymentWebhookResponseSchema = z.object({
  received: z.literal(true),
  duplicate: z.boolean(),
});

export const mockPayBodySchema = z.object({
  order_id: z.string().uuid(),
});

export const mockPayResponseSchema = z.object({
  accepted: z.literal(true),
  event_id: z.string(),
  order_id: z.string().uuid(),
});

export type PaymentWebhookBody = z.infer<typeof paymentWebhookBodySchema>;
export type MockPayBody = z.infer<typeof mockPayBodySchema>;
