import { z } from 'zod';
import { ORDER_STATUSES } from './domain/state-machine.js';

export const orderItemSchema = z.object({
  name: z.string().min(1),
  qty: z.number().int().positive(),
  price: z.number().int().nonnegative(),
});

export const createOrderBodySchema = z.object({
  restaurant_id: z.string().uuid(),
  items: z.array(orderItemSchema).min(1),
  delivery: z
    .object({
      lat: z.number().min(-90).max(90),
      lng: z.number().min(-180).max(180),
    })
    .optional(),
});

export const updateOrderStatusBodySchema = z.object({
  status: z.enum(ORDER_STATUSES),
});

export const orderIdParamsSchema = z.object({
  id: z.string().uuid(),
});

export const orderResponseSchema = z.object({
  id: z.string().uuid(),
  customer_id: z.string().uuid(),
  restaurant_id: z.string().uuid(),
  rider_id: z.string().uuid().nullable(),
  status: z.enum(ORDER_STATUSES),
  payment_status: z.enum(['PENDING', 'PAID', 'REFUND_REQUIRED']),
  total: z.number().int().nonnegative(),
  items: z.array(orderItemSchema),
  drop_lat: z.number().nullable(),
  drop_lng: z.number().nullable(),
  created_at: z.string(),
  ready_at: z.string().nullable(),
});

export type CreateOrderBody = z.infer<typeof createOrderBodySchema>;
export type UpdateOrderStatusBody = z.infer<typeof updateOrderStatusBodySchema>;
export type OrderResponse = z.infer<typeof orderResponseSchema>;
