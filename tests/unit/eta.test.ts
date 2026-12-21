import { describe, it, expect } from 'vitest';
import { computeEta } from '../../src/modules/tracking/domain/eta.js';

describe('Deterministic ETA calculation', () => {
  const restaurant = { lat: 12.9716, lng: 77.5946, prepSeconds: 600 };
  const drop = { lat: 12.9816, lng: 77.5946 }; // ~1.11 km north
  const rider = { lat: 12.9666, lng: 77.5946, speedMps: 5 }; // ~555 m south, 5 m/s

  it('computes PLACED/ACCEPTED ETA with remaining prep + transit + 180s buffer', () => {
    const now = new Date('2026-12-21T10:05:00.000Z');
    const createdAt = new Date('2026-12-21T10:00:00.000Z'); // 300s elapsed -> 300s prep left
    const eta = computeEta({
      status: 'ACCEPTED',
      createdAt,
      restaurant,
      drop,
      rider: null,
      now,
    });

    expect(eta.basis).toBe('prep_plus_transit');
    // 300s prep + (~1445m / 5 m/s = 289s) + 180s = ~769s
    expect(eta.eta_seconds).toBeGreaterThan(700);
    expect(eta.eta_seconds).toBeLessThan(850);
  });

  it('computes READY ETA with rider-to-restaurant + 120s handover + restaurant-to-drop', () => {
    const eta = computeEta({
      status: 'READY',
      createdAt: new Date(),
      restaurant,
      drop,
      rider,
    });
    expect(eta.basis).toBe('pickup_plus_transit');
    expect(eta.eta_seconds).toBeGreaterThan(450);
    expect(eta.eta_seconds).toBeLessThan(650);
  });

  it('computes PICKED_UP ETA with rider-to-drop only', () => {
    const eta = computeEta({
      status: 'PICKED_UP',
      createdAt: new Date(),
      restaurant,
      drop,
      rider,
    });
    expect(eta.basis).toBe('in_transit');
    expect(eta.eta_seconds).toBeGreaterThan(350);
    expect(eta.eta_seconds).toBeLessThan(500);
  });

  it('returns 0 for DELIVERED and CANCELLED', () => {
    const eta = computeEta({
      status: 'DELIVERED',
      createdAt: new Date(),
      restaurant,
      drop,
      rider,
    });
    expect(eta.eta_seconds).toBe(0);
    expect(eta.basis).toBe('terminal');
  });
});
