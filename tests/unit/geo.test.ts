import { describe, it, expect } from 'vitest';
import {
  haversineMeters,
  roadDistanceMeters,
  computeSmoothedSpeedMps,
} from '../../src/modules/dispatch/domain/geo.js';

describe('Geo and speed domain helpers', () => {
  it('computes haversine distance accurately', () => {
    const d = haversineMeters(12.9716, 77.5946, 12.9816, 77.5946);
    expect(d).toBeGreaterThan(1050);
    expect(d).toBeLessThan(1150);
  });

  it('applies 1.3x road factor', () => {
    const d = haversineMeters(12.9716, 77.5946, 12.9816, 77.5946);
    expect(roadDistanceMeters(12.9716, 77.5946, 12.9816, 77.5946)).toBeCloseTo(
      d * 1.3,
      2
    );
  });

  it('clamps smoothed speed between 10 km/h and 40 km/h', () => {
    const slow = computeSmoothedSpeedMps(5.0, 1, 100); // 0.01 m/s -> clamped to 10 km/h (~2.78 m/s)
    expect(slow).toBeGreaterThanOrEqual(10 / 3.6 - 0.01);

    const fast = computeSmoothedSpeedMps(5.0, 1000, 1); // 1000 m/s -> clamped to 40 km/h (~11.11 m/s)
    expect(fast).toBeLessThanOrEqual(40 / 3.6 + 0.01);
  });
});
