import { z } from 'zod';

export const invariantsResponseSchema = z.object({
  double_assigned_orders: z.number().int().nonnegative(),
  over_capacity_riders: z.number().int().nonnegative(),
  load_mismatch_riders: z.number().int().nonnegative(),
  stuck_ready_orders: z.number().int().nonnegative(),
  total_violations: z.number().int().nonnegative(),
});

export const timelineParamsSchema = z.object({
  id: z.string().uuid(),
});

export const timelineResponseSchema = z.object({
  order_id: z.string().uuid(),
  events: z.array(
    z.object({
      id: z.number().int(),
      type: z.string(),
      data: z.record(z.unknown()),
      created_at: z.string(),
    })
  ),
});

export const delaysResponseSchema = z.object({
  delays: z.array(
    z.object({
      order_id: z.string().uuid(),
      status: z.string(),
      delay_reason: z.string(),
    })
  ),
});
