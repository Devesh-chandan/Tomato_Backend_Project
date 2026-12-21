import { z } from 'zod';

export const supportAskBodySchema = z.object({
  order_id: z.string().uuid(),
  question: z.string().min(1).max(1000),
});

export const supportAskResponseSchema = z.object({
  answer: z.string(),
  status: z.string(),
  delay_reason: z.string(),
  eta_seconds: z.number().int().nonnegative(),
  facts: z.record(z.unknown()),
});
