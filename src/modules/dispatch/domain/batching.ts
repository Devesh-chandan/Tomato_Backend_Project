import { haversineMeters } from './geo.js';

export interface BatchCandidateInput {
  id: string;
  distanceMeters: number;
}

export interface PrioritizedCandidate extends BatchCandidateInput {
  batched: boolean;
}

export function prioritizeBatchCandidates(params: {
  candidates: BatchCandidateInput[];
  orderDrop: { lat: number; lng: number } | null;
  activeSameRestaurantOrders: Array<{
    riderId: string;
    dropLat: number | null;
    dropLng: number | null;
  }>;
}): PrioritizedCandidate[] {
  const { candidates, orderDrop, activeSameRestaurantOrders } = params;
  if (
    candidates.length === 0 ||
    !orderDrop ||
    activeSameRestaurantOrders.length === 0
  ) {
    return candidates.map((c) => ({ ...c, batched: false }));
  }

  const nearestDist = candidates[0]!.distanceMeters;
  const eligibleRiderIds = new Set<string>();

  for (const active of activeSameRestaurantOrders) {
    if (active.dropLat === null || active.dropLng === null) continue;
    const dropDistM = haversineMeters(
      orderDrop.lat,
      orderDrop.lng,
      active.dropLat,
      active.dropLng
    );
    if (dropDistM <= 1000) {
      eligibleRiderIds.add(active.riderId);
    }
  }

  const batched: PrioritizedCandidate[] = [];
  const regular: PrioritizedCandidate[] = [];

  for (const c of candidates) {
    if (
      eligibleRiderIds.has(c.id) &&
      c.distanceMeters - nearestDist <= 300
    ) {
      batched.push({ ...c, batched: true });
    } else {
      regular.push({ ...c, batched: false });
    }
  }

  return [...batched, ...regular];
}
