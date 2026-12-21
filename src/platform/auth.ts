import type { FastifyReply, FastifyRequest } from 'fastify';
import { SignJWT, jwtVerify } from 'jose';
import { AppError } from './errors.js';

export type UserRole = 'customer' | 'restaurant' | 'rider' | 'admin';

export interface AuthUser {
  id: string;
  role: UserRole;
}

declare module 'fastify' {
  interface FastifyRequest {
    user?: AuthUser;
  }
}

export async function signAccessToken(
  user: AuthUser,
  secret: string,
  expiresIn = '24h'
): Promise<string> {
  const key = new TextEncoder().encode(secret);
  return new SignJWT({ role: user.role })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(key);
}

export async function verifyAccessToken(
  token: string,
  secret: string
): Promise<AuthUser> {
  const key = new TextEncoder().encode(secret);
  const { payload } = await jwtVerify(token, key, {
    algorithms: ['HS256'],
  });
  const sub = payload.sub;
  const role = payload.role;
  if (
    typeof sub !== 'string' ||
    (role !== 'customer' &&
      role !== 'restaurant' &&
      role !== 'rider' &&
      role !== 'admin')
  ) {
    throw new AppError(401, 'UNAUTHORIZED', 'Invalid token payload');
  }
  return { id: sub, role };
}

export function createAuthenticateHook(
  secret: string,
  options?: { allowQueryToken?: boolean }
) {
  return async function authenticate(
    req: FastifyRequest,
    _reply: FastifyReply
  ): Promise<void> {
    const authHeader = req.headers.authorization;
    let token: string | undefined;

    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      token = authHeader.slice('Bearer '.length).trim();
    } else if (options?.allowQueryToken) {
      const query = req.query as Record<string, unknown> | undefined;
      if (query && typeof query.token === 'string' && query.token.length > 0) {
        token = query.token;
      }
    }

    if (!token) {
      throw new AppError(401, 'UNAUTHORIZED', 'Missing authentication token');
    }

    try {
      req.user = await verifyAccessToken(token, secret);
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(401, 'UNAUTHORIZED', 'Invalid or expired token');
    }
  };
}

export function requireRole(...allowed: UserRole[]) {
  return function checkRole(
    req: FastifyRequest,
    _reply: FastifyReply
  ): Promise<void> {
    if (!req.user) {
      return Promise.reject(
        new AppError(401, 'UNAUTHORIZED', 'Authentication required')
      );
    }
    if (!allowed.includes(req.user.role)) {
      return Promise.reject(
        new AppError(
          403,
          'FORBIDDEN',
          `Role ${req.user.role} is not permitted for this resource`
        )
      );
    }
    return Promise.resolve();
  };
}
