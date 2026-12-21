import { ORDER_STATUSES, type OrderStatus } from '../../orders/domain/state-machine.js';
import type { DelayReason } from './classifier.js';

export function verifyAiAnswer(
  answer: string,
  actualStatus: OrderStatus
): boolean {
  const trimmed = answer.trim();
  if (trimmed.length === 0) return false;

  const upper = trimmed.toUpperCase();
  for (const status of ORDER_STATUSES) {
    if (status === actualStatus) continue;
    const regex = new RegExp(`\\b${status}\\b`, 'i');
    if (regex.test(upper)) {
      return false;
    }
  }
  return true;
}

export function buildTemplateAnswer(facts: {
  order_id: string;
  status: OrderStatus;
  delay_reason: DelayReason;
  eta_seconds: number;
}): string {
  const etaMins = Math.max(1, Math.round(facts.eta_seconds / 60));
  if (facts.status === 'DELIVERED') {
    return `Your order is DELIVERED.`;
  }
  if (facts.status === 'CANCELLED') {
    return `Your order is CANCELLED.`;
  }

  const reasonNote: Record<DelayReason, string> = {
    PAYMENT_PENDING: 'Payment is still pending.',
    RESTAURANT_NOT_ACCEPTED: 'Waiting for the restaurant to accept your order.',
    KITCHEN_SLOW: 'The restaurant is taking longer than estimated to prepare your food.',
    NO_RIDER_NEARBY: 'We are searching for an available rider nearby.',
    OFFERS_TIMING_OUT: 'Multiple rider offers timed out; we are assigning the next rider.',
    RIDER_OFFLINE: 'Your assigned rider appears temporarily offline.',
    TRANSIT_SLOW: 'Delivery is taking longer than initially estimated due to transit.',
    NOT_LATE: 'Your order is progressing normally.',
  };

  return `Your order is currently ${facts.status}. ${reasonNote[facts.delay_reason]} Estimated arrival is in about ${etaMins} minute(s) (${facts.eta_seconds}s).`;
}
