import type { Redis } from 'ioredis';
import type { Database } from '../../platform/db.js';
import { signAccessToken } from '../../platform/auth.js';
import type { EvalActorsBody } from './schemas.js';

function randomPointWithin500m(lat: number, lng: number): { lat: number; lng: number } {
  const radiusM = 500;
  const r = radiusM * Math.sqrt(Math.random());
  const theta = Math.random() * 2 * Math.PI;
  const dLat = (r * Math.cos(theta)) / 111320;
  const dLng =
    (r * Math.sin(theta)) / (111320 * Math.max(0.01, Math.cos((lat * Math.PI) / 180)));
  return {
    lat: lat + dLat,
    lng: lng + dLng,
  };
}

export class EvalService {
  constructor(
    private readonly db: Database,
    private readonly redis: Redis,
    private readonly jwtSecret: string
  ) {}

  async createActors(input: EvalActorsBody) {
    const riderIds = Array.from({ length: input.riders }, () => crypto.randomUUID());
    const restaurantIds = Array.from({ length: input.restaurants }, () =>
      crypto.randomUUID()
    );
    const customerIds = Array.from({ length: input.customers }, () =>
      crypto.randomUUID()
    );

    await this.db.withTransaction(async (client) => {
      for (const id of riderIds) {
        await client.query(
          'INSERT INTO users (id, role, email, password_hash) VALUES ($1, $2, $3, $4)',
          [id, 'rider', `eval-rider-${id}@eval.local`, 'eval']
        );
        await client.query(
          'INSERT INTO riders (id, capacity, load) VALUES ($1, $2, 0)',
          [id, input.rider_capacity]
        );
      }

      for (const id of restaurantIds) {
        await client.query(
          'INSERT INTO users (id, role, email, password_hash) VALUES ($1, $2, $3, $4)',
          [id, 'restaurant', `eval-rest-${id}@eval.local`, 'eval']
        );
        await client.query(
          'INSERT INTO restaurants (id, lat, lng, prep_seconds) VALUES ($1, $2, $3, 600)',
          [id, input.near.lat, input.near.lng]
        );
      }

      for (const id of customerIds) {
        await client.query(
          'INSERT INTO users (id, role, email, password_hash) VALUES ($1, $2, $3, $4)',
          [id, 'customer', `eval-cust-${id}@eval.local`, 'eval']
        );
      }
    });

    if (riderIds.length > 0) {
      const nowMs = Date.now();
      const pipeline = this.redis.pipeline();
      for (const id of riderIds) {
        const pt = randomPointWithin500m(input.near.lat, input.near.lng);
        pipeline.geoadd('riders:geo', pt.lng, pt.lat, id);
        pipeline.zadd('riders:seen', nowMs, id);
        pipeline.hset(`rider:${id}`, {
          lat: pt.lat.toString(),
          lng: pt.lng.toString(),
          speed_mps: '5',
          updated_at: nowMs.toString(),
        });
      }
      await pipeline.exec();
    }

    const riders = await Promise.all(
      riderIds.map(async (id) => ({
        id,
        token: await signAccessToken({ id, role: 'rider' }, this.jwtSecret),
        capacity: input.rider_capacity,
      }))
    );

    const restaurants = await Promise.all(
      restaurantIds.map(async (id) => ({
        id,
        token: await signAccessToken({ id, role: 'restaurant' }, this.jwtSecret),
      }))
    );

    const customers = await Promise.all(
      customerIds.map(async (id) => ({
        id,
        token: await signAccessToken({ id, role: 'customer' }, this.jwtSecret),
      }))
    );

    return { riders, restaurants, customers };
  }
}
