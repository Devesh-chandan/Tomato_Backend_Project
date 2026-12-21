import type { PoolClient } from 'pg';
import type { Database } from '../../platform/db.js';
import type { UserRole } from '../../platform/auth.js';

export interface UserRecord {
  id: string;
  role: UserRole;
  email: string;
  password_hash: string;
}

export class AuthRepository {
  constructor(private readonly db: Database) {}

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const res = await this.db.query<UserRecord>(
      'SELECT id, role, email, password_hash FROM users WHERE email = $1',
      [email]
    );
    return res.rows[0] ?? null;
  }

  async createUser(
    client: PoolClient,
    params: { id: string; role: UserRole; email: string; passwordHash: string }
  ): Promise<void> {
    await client.query(
      'INSERT INTO users (id, role, email, password_hash) VALUES ($1, $2, $3, $4)',
      [params.id, params.role, params.email, params.passwordHash]
    );
  }

  async createRestaurant(
    client: PoolClient,
    params: { id: string; lat: number; lng: number; prepSeconds: number }
  ): Promise<void> {
    await client.query(
      'INSERT INTO restaurants (id, lat, lng, prep_seconds) VALUES ($1, $2, $3, $4)',
      [params.id, params.lat, params.lng, params.prepSeconds]
    );
  }

  async createRider(
    client: PoolClient,
    params: { id: string; capacity: number }
  ): Promise<void> {
    await client.query(
      'INSERT INTO riders (id, capacity, load) VALUES ($1, $2, 0)',
      [params.id, params.capacity]
    );
  }
}
