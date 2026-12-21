import type {
  EvalActorsResult,
  OverviewSnapshot,
  SupportAnswer,
} from '../types.ts';

async function requestJson<T>(
  path: string,
  init?: RequestInit & { token?: string }
): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  if (init?.token) {
    headers.set('authorization', `Bearer ${init.token}`);
  }
  const res = await fetch(path, { ...init, headers });
  if (res.status === 204) {
    return undefined as T;
  }
  const data = (await res.json()) as T & {
    error?: { code: string; message: string };
  };
  if (!res.ok) {
    throw new Error(data.error?.message ?? `Request failed (${res.status})`);
  }
  return data;
}

export const api = {
  health: () =>
    requestJson<{ status: string; postgres: string; redis: string }>('/health'),

  getAdminEvalToken: () =>
    requestJson<{ token: string }>('/api/eval/admin-token', { method: 'POST' }),

  seedEvalActors: (payload: {
    riders: number;
    restaurants: number;
    customers: number;
    near: { lat: number; lng: number };
    rider_capacity: number;
  }) =>
    requestJson<EvalActorsResult>('/api/eval/actors', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getOverview: (adminToken: string) =>
    requestJson<OverviewSnapshot>('/api/ops/overview', { token: adminToken }),

  getDelays: (adminToken: string) =>
    requestJson<{
      delays: Array<{ order_id: string; status: string; delay_reason: string }>;
    }>('/api/ops/delays', { token: adminToken }),

  getOrderTimeline: (orderId: string, adminToken: string) =>
    requestJson<{
      order_id: string;
      events: Array<{
        id: number;
        type: string;
        data: Record<string, unknown>;
        created_at: string;
      }>;
    }>(`/api/ops/orders/${orderId}/timeline`, { token: adminToken }),

  createOrder: (
    customerToken: string,
    idempotencyKey: string,
    body: {
      restaurant_id: string;
      items: Array<{ name: string; qty: number; price: number }>;
      delivery?: { lat: number; lng: number };
    }
  ) =>
    requestJson<{ id: string; status: string; total: number }>('/api/orders', {
      method: 'POST',
      token: customerToken,
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(body),
    }),

  mockPayOrder: (customerToken: string, orderId: string) =>
    requestJson<{ accepted: true; event_id: string; order_id: string }>(
      '/api/payments/mock/pay',
      {
        method: 'POST',
        token: customerToken,
        body: JSON.stringify({ order_id: orderId }),
      }
    ),

  updateOrderStatus: (token: string, orderId: string, status: string) =>
    requestJson<{ id: string; status: string }>(
      `/api/orders/${orderId}/status`,
      {
        method: 'POST',
        token,
        body: JSON.stringify({ status }),
      }
    ),

  getRiderOffers: (riderToken: string, riderId: string) =>
    requestJson<{ offers: Array<{ offer_id: string; order_id: string }> }>(
      `/api/riders/${riderId}/offers`,
      { token: riderToken }
    ),

  acceptRiderOffer: (riderToken: string, riderId: string, offerId: string) =>
    requestJson<{ accepted: true; offer_id: string; order_id: string }>(
      `/api/riders/${riderId}/offers/${offerId}/accept`,
      { method: 'POST', token: riderToken }
    ),

  pingRiderLocation: (
    riderToken: string,
    riderId: string,
    lat: number,
    lng: number
  ) =>
    requestJson<void>(`/api/riders/${riderId}/location`, {
      method: 'POST',
      token: riderToken,
      body: JSON.stringify({ lat, lng }),
    }),

  askSupport: (token: string, orderId: string, question: string) =>
    requestJson<SupportAnswer>('/api/support/ask', {
      method: 'POST',
      token,
      body: JSON.stringify({ order_id: orderId, question }),
    }),
};
