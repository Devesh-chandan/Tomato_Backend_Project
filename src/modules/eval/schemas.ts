import { z } from 'zod';

export const evalActorsBodySchema = z.object({
  riders: z.number().int().min(0).max(1000).default(0),
  restaurants: z.number().int().min(0).max(1000).default(0),
  customers: z.number().int().min(0).max(1000).default(0),
  near: z.object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
  }),
  rider_capacity: z.number().int().positive().max(20).default(2),
});

export const evalActorsResponseSchema = z.object({
  riders: z.array(
    z.object({
      id: z.string().uuid(),
      token: z.string(),
      capacity: z.number().int().positive(),
    })
  ),
  restaurants: z.array(
    z.object({
      id: z.string().uuid(),
      token: z.string(),
    })
  ),
  customers: z.array(
    z.object({
      id: z.string().uuid(),
      token: z.string(),
    })
  ),
});

export type EvalActorsBody = z.infer<typeof evalActorsBodySchema>;
