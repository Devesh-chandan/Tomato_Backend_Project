import type { OrderStatus, PaymentStatus } from '../../orders/domain/state-machine.js';

export type DelayReason =
  | 'PAYMENT_PENDING'
  | 'RESTAURANT_NOT_ACCEPTED'
  | 'KITCHEN_SLOW'
  | 'NO_RIDER_NEARBY'
  | 'OFFERS_TIMING_OUT'
  | 'RIDER_OFFLINE'
  | 'TRANSIT_SLOW'
  | 'NOT_LATE';

export interface DelayClassificationInput {
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  createdAt: Date;
  readyAt: Date | null;
  prepSeconds: number;
  riderId: string | null;
  riderOnline: boolean;
  expiredOfferCount: number;
  noRiderCount: number;
  firstEtaAt?: Date | null;
  now?: Date;
}

export function classifyDelayReason(input: DelayClassificationInput): DelayReason {
  const now = input.now ?? new Date();
  const ageSec = (now.getTime() - input.createdAt.getTime()) / 1000;

  if (input.status === 'DELIVERED' || input.status === 'CANCELLED') {
    return 'NOT_LATE';
  }

  if (input.paymentStatus === 'PENDING' && ageSec > 120) {
    return 'PAYMENT_PENDING';
  }

  if (input.status === 'PLACED' && input.paymentStatus === 'PAID' && ageSec > 180) {
    return 'RESTAURANT_NOT_ACCEPTED';
  }

  if (input.status === 'ACCEPTED' && ageSec > input.prepSeconds) {
    return 'KITCHEN_SLOW';
  }

  if (input.riderId !== null && !input.riderOnline) {
    return 'RIDER_OFFLINE';
  }

  if (input.status === 'READY' && input.riderId === null) {
    if (input.expiredOfferCount >= 2) {
      return 'OFFERS_TIMING_OUT';
    }
    if (input.noRiderCount > 0) {
      return 'NO_RIDER_NEARBY';
    }
  }

  if (
    input.status === 'PICKED_UP' &&
    input.firstEtaAt &&
    now.getTime() - input.firstEtaAt.getTime() > 300_000
  ) {
    return 'TRANSIT_SLOW';
  }

  return 'NOT_LATE';
}
