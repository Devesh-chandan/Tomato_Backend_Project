import { describe, it, expect } from 'vitest';
import { prioritizeBatchCandidates } from '../../src/modules/dispatch/domain/batching.js';

describe('Order batching domain logic', () => {
  it('prefers a rider heading to the same restaurant with drop within 1 km and <= 300 m detour', () => {
    const candidates = [
      { id: 'r1', distanceMeters: 400 },
      { id: 'r2', distanceMeters: 600 }, // 200m farther (<= 300m)
    ];

    const prioritized = prioritizeBatchCandidates({
      candidates,
      orderDrop: { lat: 12.98, lng: 77.6 },
      activeSameRestaurantOrders: [
        { riderId: 'r2', dropLat: 12.982, dropLng: 77.601 }, // ~247m away
      ],
    });

    expect(prioritized[0]!.id).toBe('r2');
    expect(prioritized[0]!.batched).toBe(true);
  });

  it('does not batch when detour exceeds 300 m', () => {
    const candidates = [
      { id: 'r1', distanceMeters: 200 },
      { id: 'r2', distanceMeters: 700 }, // 500m farther (> 300m)
    ];

    const prioritized = prioritizeBatchCandidates({
      candidates,
      orderDrop: { lat: 12.98, lng: 77.6 },
      activeSameRestaurantOrders: [
        { riderId: 'r2', dropLat: 12.982, dropLng: 77.601 },
      ],
    });

    expect(prioritized[0]!.id).toBe('r1');
    expect(prioritized[0]!.batched).toBe(false);
  });
});
