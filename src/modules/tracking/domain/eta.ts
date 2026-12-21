import {
  DEFAULT_SPEED_MPS,
  clampSpeedMps,
  roadDistanceMeters,
} from '../../dispatch/domain/geo.js';
import type { OrderStatus } from '../../orders/domain/state-machine.js';

export interface EtaInput {
  status: OrderStatus;
  createdAt: Date;
  restaurant: { lat: number; lng: number; prepSeconds: number };
  drop: { lat: number; lng: number } | null;
  rider: { lat: number; lng: number; speedMps: number } | null;
  now?: Date;
}

export interface EtaResult {
  eta_seconds: number;
  eta_at: string;
  basis: string;
}

export function computeEta(input: EtaInput): EtaResult {
  const now = input.now ?? new Date();
  const speed = input.rider
    ? clampSpeedMps(input.rider.speedMps)
    : DEFAULT_SPEED_MPS;
  const drop = input.drop ?? {
    lat: input.restaurant.lat,
    lng: input.restaurant.lng,
  };

  let etaSeconds = 0;
  let basis = 'terminal';

  if (input.status === 'PLACED' || input.status === 'ACCEPTED') {
    const elapsedS = Math.max(
      0,
      (now.getTime() - input.createdAt.getTime()) / 1000
    );
    const remainingPrep = Math.max(0, input.restaurant.prepSeconds - elapsedS);
    const restToDropM = roadDistanceMeters(
      input.restaurant.lat,
      input.restaurant.lng,
      drop.lat,
      drop.lng
    );
    etaSeconds = Math.round(remainingPrep + restToDropM / speed + 180);
    basis = 'prep_plus_transit';
  } else if (input.status === 'READY') {
    const riderToRestM = input.rider
      ? roadDistanceMeters(
          input.rider.lat,
          input.rider.lng,
          input.restaurant.lat,
          input.restaurant.lng
        )
      : 1000;
    const restToDropM = roadDistanceMeters(
      input.restaurant.lat,
      input.restaurant.lng,
      drop.lat,
      drop.lng
    );
    etaSeconds = Math.round(
      riderToRestM / speed + 120 + restToDropM / speed
    );
    basis = 'pickup_plus_transit';
  } else if (input.status === 'PICKED_UP') {
    const fromLat = input.rider?.lat ?? input.restaurant.lat;
    const fromLng = input.rider?.lng ?? input.restaurant.lng;
    const riderToDropM = roadDistanceMeters(fromLat, fromLng, drop.lat, drop.lng);
    etaSeconds = Math.round(riderToDropM / speed);
    basis = 'in_transit';
  }

  const etaAt = new Date(now.getTime() + etaSeconds * 1000).toISOString();
  return { eta_seconds: etaSeconds, eta_at: etaAt, basis };
}
