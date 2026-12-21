export type NavPage =
  | 'dispatch'
  | 'orders'
  | 'riders'
  | 'payments'
  | 'support'
  | 'analytics'
  | 'settings';

export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'READY'
  | 'PICKED_UP'
  | 'DELIVERED'
  | 'CANCELLED';

export type PaymentStatus = 'PENDING' | 'PAID' | 'REFUND_REQUIRED';

export interface OverviewOrder {
  id: string;
  customer_id: string;
  restaurant_id: string;
  rider_id: string | null;
  status: OrderStatus;
  payment_status: PaymentStatus;
  total: number;
  drop_lat: number | null;
  drop_lng: number | null;
  rest_lat: number;
  rest_lng: number;
  created_at: string;
  ready_at: string | null;
}

export interface OverviewRider {
  id: string;
  email: string;
  capacity: number;
  load: number;
  online: boolean;
  lat: number | null;
  lng: number | null;
  speed_mps: number | null;
  updated_at: string | null;
}

export interface OverviewRestaurant {
  id: string;
  lat: number;
  lng: number;
  prep_seconds: number;
}

export interface InvariantsReport {
  double_assigned_orders: number;
  over_capacity_riders: number;
  load_mismatch_riders: number;
  stuck_ready_orders: number;
  total_violations: number;
}

export interface OverviewSnapshot {
  invariants: InvariantsReport;
  orders: OverviewOrder[];
  riders: OverviewRider[];
  restaurants: OverviewRestaurant[];
  webhooks: Array<{ event_id: string; received_at: string }>;
}

export interface EvalActorsResult {
  riders: Array<{ id: string; token: string; capacity: number }>;
  restaurants: Array<{ id: string; token: string }>;
  customers: Array<{ id: string; token: string }>;
}

export interface TrackingSnapshot {
  order_id: string;
  status: OrderStatus;
  rider_id: string | null;
  rider_location: {
    lat: number;
    lng: number;
    speed_mps: number;
    updated_at: string;
  } | null;
  eta: {
    eta_seconds: number;
    eta_at: string;
    basis: string;
  };
}

export interface SupportAnswer {
  answer: string;
  status: string;
  delay_reason: string;
  eta_seconds: number;
  facts: Record<string, unknown>;
}
