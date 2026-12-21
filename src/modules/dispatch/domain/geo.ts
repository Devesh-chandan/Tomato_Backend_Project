const EARTH_RADIUS_M = 6371000;
const MIN_SPEED_MPS = 10 / 3.6; // 10 km/h
const MAX_SPEED_MPS = 40 / 3.6; // 40 km/h
export const DEFAULT_SPEED_MPS = 18 / 3.6; // 18 km/h

export function haversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_M * c;
}

export function roadDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  return haversineMeters(lat1, lng1, lat2, lng2) * 1.3;
}

export function clampSpeedMps(speedMps: number): number {
  return Math.min(MAX_SPEED_MPS, Math.max(MIN_SPEED_MPS, speedMps));
}

export function computeSmoothedSpeedMps(
  prevSpeedMps: number,
  distanceMeters: number,
  elapsedSeconds: number
): number {
  if (elapsedSeconds <= 0) return clampSpeedMps(prevSpeedMps);
  const instant = clampSpeedMps(distanceMeters / elapsedSeconds);
  const smoothed = 0.7 * clampSpeedMps(prevSpeedMps) + 0.3 * instant;
  return clampSpeedMps(smoothed);
}
