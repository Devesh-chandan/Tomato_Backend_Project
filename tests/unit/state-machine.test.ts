import { describe, it, expect } from 'vitest';
import {
  canTransition,
  ORDER_STATUSES,
  ACTOR_ROLES,
  type OrderStatus,
  type ActorRole,
} from '../../src/modules/orders/domain/state-machine.js';

describe('Order state machine (every state x actor pair)', () => {
  const legalCases: Array<{
    from: OrderStatus;
    to: OrderStatus;
    actor: ActorRole;
    paymentStatus?: 'PENDING' | 'PAID' | 'REFUND_REQUIRED';
    hasRider?: boolean;
  }> = [
    { from: 'PLACED', to: 'ACCEPTED', actor: 'restaurant', paymentStatus: 'PAID' },
    { from: 'ACCEPTED', to: 'READY', actor: 'restaurant' },
    { from: 'READY', to: 'PICKED_UP', actor: 'rider', hasRider: true },
    { from: 'PICKED_UP', to: 'DELIVERED', actor: 'rider', hasRider: true },
    { from: 'PLACED', to: 'CANCELLED', actor: 'customer' },
    { from: 'PLACED', to: 'CANCELLED', actor: 'restaurant' },
    { from: 'PLACED', to: 'CANCELLED', actor: 'admin' },
    { from: 'ACCEPTED', to: 'CANCELLED', actor: 'restaurant' },
    { from: 'ACCEPTED', to: 'CANCELLED', actor: 'admin' },
    { from: 'READY', to: 'CANCELLED', actor: 'restaurant' },
    { from: 'READY', to: 'CANCELLED', actor: 'admin' },
  ];

  it('allows all legal transitions when preconditions are met', () => {
    for (const c of legalCases) {
      const result = canTransition({
        from: c.from,
        to: c.to,
        actorRole: c.actor,
        isOwner: true,
        paymentStatus: c.paymentStatus ?? 'PAID',
        hasAssignedRider: c.hasRider ?? false,
      });
      expect(result.allowed, `${c.from}->${c.to} by ${c.actor}`).toBe(true);
    }
  });

  it('rejects PLACED -> ACCEPTED when payment_status is not PAID', () => {
    const result = canTransition({
      from: 'PLACED',
      to: 'ACCEPTED',
      actorRole: 'restaurant',
      isOwner: true,
      paymentStatus: 'PENDING',
      hasAssignedRider: false,
    });
    expect(result.allowed).toBe(false);
    if (!result.allowed) {
      expect(result.statusCode).toBe(409);
      expect(result.code).toBe('PAYMENT_REQUIRED');
    }
  });

  it('rejects READY -> PICKED_UP when no rider is assigned', () => {
    const result = canTransition({
      from: 'READY',
      to: 'PICKED_UP',
      actorRole: 'rider',
      isOwner: true,
      paymentStatus: 'PAID',
      hasAssignedRider: false,
    });
    expect(result.allowed).toBe(false);
    if (!result.allowed) {
      expect(result.statusCode).toBe(409);
      expect(result.code).toBe('ILLEGAL_TRANSITION');
    }
  });

  it('rejects every other state/to/actor combination including self-transitions', () => {
    const legalKey = new Set(
      legalCases.map((c) => `${c.from}:${c.to}:${c.actor}`)
    );

    for (const from of ORDER_STATUSES) {
      for (const to of ORDER_STATUSES) {
        for (const actor of ACTOR_ROLES) {
          if (legalKey.has(`${from}:${to}:${actor}`)) continue;

          const result = canTransition({
            from,
            to,
            actorRole: actor,
            isOwner: true,
            paymentStatus: 'PAID',
            hasAssignedRider: true,
          });
          expect(
            result.allowed,
            `Expected ${from}->${to} by ${actor} to be rejected`
          ).toBe(false);
          if (!result.allowed) {
            expect([403, 409]).toContain(result.statusCode);
          }
        }
      }
    }
  });

  it('rejects non-owner actors (except admin)', () => {
    const result = canTransition({
      from: 'PLACED',
      to: 'CANCELLED',
      actorRole: 'customer',
      isOwner: false,
      paymentStatus: 'PENDING',
      hasAssignedRider: false,
    });
    expect(result.allowed).toBe(false);
    if (!result.allowed) {
      expect(result.statusCode).toBe(403);
    }
  });
});
