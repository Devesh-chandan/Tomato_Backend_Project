import type { Redis } from 'ioredis';
import type { Database } from '../../platform/db.js';
import { AppError } from '../../platform/errors.js';
import {
  computeSmoothedSpeedMps,
  DEFAULT_SPEED_MPS,
  haversineMeters,
} from '../dispatch/domain/geo.js';

export interface NearbyRider {
  id: string;
  distanceMeters: number;
}

export interface RiderPosition {
  lat: number;
  lng: number;
  speedMps: number;
  updatedAtMs: number;
}

export class LocationsService {
  constructor(
    private readonly db: Database,
    private readonly redis: Redis,
    private readonly riderStaleSeconds: number
  ) {}

  async recordPing(
    riderId: string,
    actorId: string,
    lat: number,
    lng: number
  ): Promise<void> {
    if (riderId !== actorId) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'You can only update your own location'
      );
    }

    const nowMs = Date.now();
    const prev = await this.redis.hgetall(`rider:${riderId}`);

    let speedMps = DEFAULT_SPEED_MPS;
    if (prev.lat && prev.lng && prev.updated_at) {
      const prevLat = Number(prev.lat);
      const prevLng = Number(prev.lng);
      const prevTs = Number(prev.updated_at);
      const prevSpeed = prev.speed_mps ? Number(prev.speed_mps) : DEFAULT_SPEED_MPS;
      const elapsedS = (nowMs - prevTs) / 1000;
      const distM = haversineMeters(prevLat, prevLng, lat, lng);
      if (elapsedS > 0.2) {
        speedMps = computeSmoothedSpeedMps(prevSpeed, distM, elapsedS);
      } else {
        speedMps = prevSpeed;
      }
    }

    const orderIds = await this.redis.smembers(`rider:${riderId}:orders`);

    const pipeline = this.redis.pipeline();
    pipeline.geoadd('riders:geo', lng, lat, riderId);
    pipeline.zadd('riders:seen', nowMs, riderId);
    pipeline.hset(`rider:${riderId}`, {
      lat: lat.toString(),
      lng: lng.toString(),
      speed_mps: speedMps.toString(),
      updated_at: nowMs.toString(),
    });

    if (orderIds.length > 0) {
      const payload = JSON.stringify({
        type: 'rider_location',
        data: {
          rider_id: riderId,
          lat,
          lng,
          speed_mps: speedMps,
          ts: nowMs,
        },
      });
      for (const orderId of orderIds) {
        pipeline.publish(`order:${orderId}`, payload);
      }
    }

    await pipeline.exec();
  }

  async getRiderPosition(riderId: string): Promise<RiderPosition | null> {
    const data = await this.redis.hgetall(`rider:${riderId}`);
    if (!data.lat || !data.lng || !data.updated_at) {
      return null;
    }
    return {
      lat: Number(data.lat),
      lng: Number(data.lng),
      speedMps: data.speed_mps ? Number(data.speed_mps) : DEFAULT_SPEED_MPS,
      updatedAtMs: Number(data.updated_at),
    };
  }

  async findNearbyFreshRiders(
    lat: number,
    lng: number,
    radiusMeters: number,
    count = 20
  ): Promise<NearbyRider[]> {
    const raw = (await this.redis.call(
      'GEOSEARCH',
      'riders:geo',
      'FROMLONLAT',
      lng.toString(),
      lat.toString(),
      'BYRADIUS',
      radiusMeters.toString(),
      'm',
      'ASC',
      'COUNT',
      count.toString(),
      'WITHDIST'
    )) as Array<[string, string]>;

    if (!Array.isArray(raw) || raw.length === 0) {
      return [];
    }

    const ids = raw.map((entry) => entry[0]);
    const scores = await this.redis.zmscore('riders:seen', ...ids);
    const cutoffMs = Date.now() - this.riderStaleSeconds * 1000;

    const fresh: NearbyRider[] = [];
    for (let i = 0; i < raw.length; i++) {
      const entry = raw[i];
      const scoreStr = scores[i];
      if (!entry || !scoreStr) continue;
      const seenMs = Number(scoreStr);
      if (seenMs > cutoffMs) {
        fresh.push({
          id: entry[0],
          distanceMeters: Math.round(Number(entry[1])),
        });
      }
    }
    return fresh;
  }

  async removeStaleRiders(): Promise<string[]> {
    const cutoffMs = Date.now() - this.riderStaleSeconds * 1000;
    const staleIds = await this.redis.zrangebyscore(
      'riders:seen',
      '-inf',
      cutoffMs.toString()
    );
    if (staleIds.length === 0) {
      return [];
    }
    const pipeline = this.redis.pipeline();
    pipeline.zrem('riders:geo', ...staleIds);
    pipeline.zrem('riders:seen', ...staleIds);
    await pipeline.exec();
    return staleIds;
  }

  async attachRiderToOrder(riderId: string, orderId: string): Promise<void> {
    await this.redis.sadd(`rider:${riderId}:orders`, orderId);
  }

  async detachRiderFromOrder(riderId: string, orderId: string): Promise<void> {
    await this.redis.srem(`rider:${riderId}:orders`, orderId);
  }

  async isRiderFresh(riderId: string, graceSeconds?: number): Promise<boolean> {
    const score = await this.redis.zscore('riders:seen', riderId);
    if (!score) return false;
    const windowMs = (graceSeconds ?? this.riderStaleSeconds) * 1000;
    return Number(score) > Date.now() - windowMs;
  }

  // Used by ops audit to check db existence if needed
  getDb(): Database {
    return this.db;
  }
}
