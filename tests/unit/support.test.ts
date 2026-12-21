import { describe, it, expect } from 'vitest';
import { classifyDelayReason } from '../../src/modules/support/domain/classifier.js';
import {
  buildTemplateAnswer,
  verifyAiAnswer,
} from '../../src/modules/support/domain/verifier.js';

describe('Delay classifier', () => {
  it('classifies PAYMENT_PENDING when unpaid for > 2 min', () => {
    const now = new Date('2026-12-21T10:03:00Z');
    const reason = classifyDelayReason({
      status: 'PLACED',
      paymentStatus: 'PENDING',
      createdAt: new Date('2026-12-21T10:00:00Z'),
      readyAt: null,
      prepSeconds: 600,
      riderId: null,
      riderOnline: false,
      expiredOfferCount: 0,
      noRiderCount: 0,
      now,
    });
    expect(reason).toBe('PAYMENT_PENDING');
  });

  it('classifies OFFERS_TIMING_OUT when 2+ offers expired', () => {
    const reason = classifyDelayReason({
      status: 'READY',
      paymentStatus: 'PAID',
      createdAt: new Date('2026-12-21T10:00:00Z'),
      readyAt: new Date('2026-12-21T10:05:00Z'),
      prepSeconds: 600,
      riderId: null,
      riderOnline: false,
      expiredOfferCount: 2,
      noRiderCount: 0,
      now: new Date('2026-12-21T10:07:00Z'),
    });
    expect(reason).toBe('OFFERS_TIMING_OUT');
  });

  it('classifies RIDER_OFFLINE when assigned rider is offline', () => {
    const reason = classifyDelayReason({
      status: 'PICKED_UP',
      paymentStatus: 'PAID',
      createdAt: new Date('2026-12-21T10:00:00Z'),
      readyAt: new Date('2026-12-21T10:05:00Z'),
      prepSeconds: 600,
      riderId: 'rider-1',
      riderOnline: false,
      expiredOfferCount: 0,
      noRiderCount: 0,
      now: new Date('2026-12-21T10:08:00Z'),
    });
    expect(reason).toBe('RIDER_OFFLINE');
  });
});

describe('AI answer verifier and template fallback', () => {
  it('rejects answers that mention a different order status', () => {
    expect(
      verifyAiAnswer('Your order has been DELIVERED!', 'READY')
    ).toBe(false);
    expect(
      verifyAiAnswer('Your order is READY and waiting for pickup.', 'READY')
    ).toBe(true);
  });

  it('builds a grounded template answer', () => {
    const text = buildTemplateAnswer({
      order_id: 'ord-1',
      status: 'READY',
      delay_reason: 'OFFERS_TIMING_OUT',
      eta_seconds: 480,
    });
    expect(text).toContain('READY');
    expect(text).toContain('8');
  });
});
