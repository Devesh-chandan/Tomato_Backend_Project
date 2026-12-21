import { z } from 'zod';

export const riderIdParamsSchema = z.object({
  id: z.string().uuid(),
});

export const riderLocationBodySchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});

export type RiderLocationBody = z.infer<typeof riderLocationBodySchema>;
