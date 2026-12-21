import { z } from 'zod';

export const riderOffersParamsSchema = z.object({
  id: z.string().uuid(),
});

export const riderOffersResponseSchema = z.object({
  offers: z.array(
    z.object({
      offer_id: z.string().uuid(),
      order_id: z.string().uuid(),
    })
  ),
});

export const acceptOfferParamsSchema = z.object({
  id: z.string().uuid(),
  offerId: z.string().uuid(),
});

export const acceptOfferResponseSchema = z.object({
  accepted: z.literal(true),
  offer_id: z.string().uuid(),
  order_id: z.string().uuid(),
  rider_id: z.string().uuid(),
});
