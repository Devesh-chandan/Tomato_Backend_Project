import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Database } from '../../platform/db.js';
import { AppError } from '../../platform/errors.js';
import { signAccessToken } from '../../platform/auth.js';
import { AuthRepository } from './repository.js';
import type { LoginBody, RegisterBody } from './schemas.js';

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [salt, expectedHex] = stored.split(':');
  if (!salt || !expectedHex) return false;
  const derived = scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}

export class AuthService {
  private readonly repo: AuthRepository;

  constructor(
    private readonly db: Database,
    private readonly jwtSecret: string
  ) {
    this.repo = new AuthRepository(db);
  }

  async register(input: RegisterBody) {
    const existing = await this.repo.findUserByEmail(input.email);
    if (existing) {
      throw new AppError(409, 'EMAIL_EXISTS', 'Email is already registered');
    }

    if (
      input.role === 'restaurant' &&
      (input.lat === undefined || input.lng === undefined)
    ) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Restaurant registration requires lat and lng'
      );
    }

    const id = crypto.randomUUID();
    const passwordHash = hashPassword(input.password);

    await this.db.withTransaction(async (client) => {
      await this.repo.createUser(client, {
        id,
        role: input.role,
        email: input.email,
        passwordHash,
      });

      if (input.role === 'restaurant') {
        await this.repo.createRestaurant(client, {
          id,
          lat: input.lat!,
          lng: input.lng!,
          prepSeconds: input.prep_seconds ?? 600,
        });
      } else if (input.role === 'rider') {
        await this.repo.createRider(client, {
          id,
          capacity: input.capacity ?? 2,
        });
      }
    });

    const token = await signAccessToken({ id, role: input.role }, this.jwtSecret);
    return {
      user: { id, email: input.email, role: input.role },
      token,
    };
  }

  async login(input: LoginBody) {
    const user = await this.repo.findUserByEmail(input.email);
    if (!user || !verifyPassword(input.password, user.password_hash)) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }

    const token = await signAccessToken(
      { id: user.id, role: user.role },
      this.jwtSecret
    );
    return {
      user: { id: user.id, email: user.email, role: user.role },
      token,
    };
  }
}
