export const ORDER_STATUSES = [
  'PLACED',
  'ACCEPTED',
  'READY',
  'PICKED_UP',
  'DELIVERED',
  'CANCELLED',
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ACTOR_ROLES = [
  'customer',
  'restaurant',
  'rider',
  'admin',
] as const;

export type ActorRole = (typeof ACTOR_ROLES)[number];

export type PaymentStatus = 'PENDING' | 'PAID' | 'REFUND_REQUIRED';

export interface TransitionInput {
  from: OrderStatus;
  to: OrderStatus;
  actorRole: ActorRole;
  isOwner: boolean;
  paymentStatus: PaymentStatus;
  hasAssignedRider: boolean;
}

export type TransitionResult =
  | { allowed: true }
  | { allowed: false; statusCode: 403 | 409; code: string; message: string };

const ALLOWED_ACTORS: Record<string, readonly ActorRole[]> = {
  'PLACED->ACCEPTED': ['restaurant'],
  'ACCEPTED->READY': ['restaurant'],
  'READY->PICKED_UP': ['rider'],
  'PICKED_UP->DELIVERED': ['rider'],
  'PLACED->CANCELLED': ['customer', 'restaurant', 'admin'],
  'ACCEPTED->CANCELLED': ['restaurant', 'admin'],
  'READY->CANCELLED': ['restaurant', 'admin'],
};

export function canTransition(input: TransitionInput): TransitionResult {
  if (input.actorRole !== 'admin' && !input.isOwner) {
    return {
      allowed: false,
      statusCode: 403,
      code: 'FORBIDDEN',
      message: 'You do not have permission to update this order',
    };
  }

  if (input.from === input.to) {
    return {
      allowed: false,
      statusCode: 409,
      code: 'ILLEGAL_TRANSITION',
      message: `Order is already in ${input.from} status`,
    };
  }

  const key = `${input.from}->${input.to}`;
  const allowedRoles = ALLOWED_ACTORS[key];
  if (!allowedRoles || !allowedRoles.includes(input.actorRole)) {
    return {
      allowed: false,
      statusCode: 409,
      code: 'ILLEGAL_TRANSITION',
      message: `Transition ${input.from} -> ${input.to} is not allowed for role ${input.actorRole}`,
    };
  }

  if (key === 'PLACED->ACCEPTED' && input.paymentStatus !== 'PAID') {
    return {
      allowed: false,
      statusCode: 409,
      code: 'PAYMENT_REQUIRED',
      message: 'Order must be paid before restaurant can accept',
    };
  }

  if (key === 'READY->PICKED_UP' && !input.hasAssignedRider) {
    return {
      allowed: false,
      statusCode: 409,
      code: 'ILLEGAL_TRANSITION',
      message: 'Order must have an assigned rider before pickup',
    };
  }

  return { allowed: true };
}
