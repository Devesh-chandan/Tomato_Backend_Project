import { useCallback, useEffect, useState } from 'react';
import { api } from './api/client.ts';
import type {
  EvalActorsResult,
  NavPage,
  OverviewOrder,
  OverviewRider,
  OverviewSnapshot,
  TrackingSnapshot,
} from './types.ts';
import { NavigationRail } from './components/NavigationRail.tsx';
import type { ConnectionState } from './components/LiveBadge.tsx';
import { CreateOrderModal } from './components/CreateOrderModal.tsx';
import { DispatchPage } from './pages/DispatchPage.tsx';
import { OrdersPage } from './pages/OrdersPage.tsx';
import { RidersPage } from './pages/RidersPage.tsx';
import { PaymentsPage } from './pages/PaymentsPage.tsx';
import { SupportPage } from './pages/SupportPage.tsx';
import { AnalyticsPage } from './pages/AnalyticsPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';

export function App() {
  const [page, setPage] = useState<NavPage>('dispatch');
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [evalActors, setEvalActors] = useState<EvalActorsResult | null>(null);
  const [snapshot, setSnapshot] = useState<OverviewSnapshot | null>(null);
  const [delays, setDelays] = useState<
    Array<{ order_id: string; status: string; delay_reason: string }>
  >([]);
  const [health, setHealth] = useState<{
    status: string;
    postgres: string;
    redis: string;
  } | null>(null);
  const [connState, setConnState] = useState<ConnectionState>('reconnecting');
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [selectedRiderId, setSelectedRiderId] = useState<string | null>(null);
  const [sseSnapshot, setSseSnapshot] = useState<TrackingSnapshot | null>(null);
  const [showOrderModal, setShowOrderModal] = useState(false);

  useEffect(() => {
    void api
      .getAdminEvalToken()
      .then((res) => setAdminToken(res.token))
      .catch(() => setConnState('offline'));
    void api
      .health()
      .then(setHealth)
      .catch(() => {});
  }, []);

  const refreshOverview = useCallback(async () => {
    if (!adminToken) return;
    try {
      const [ov, dl] = await Promise.all([
        api.getOverview(adminToken),
        api.getDelays(adminToken),
      ]);
      setSnapshot(ov);
      setDelays(dl.delays);
      setConnState('live');
      setLastUpdated(new Date());
      setSelectedOrderId((prev) => prev ?? ov.orders[0]?.id ?? null);
    } catch {
      setConnState('reconnecting');
    }
  }, [adminToken]);

  useEffect(() => {
    if (!adminToken) return;
    void refreshOverview();
    const timer = setInterval(() => {
      void refreshOverview();
    }, 3000);
    return () => clearInterval(timer);
  }, [adminToken, refreshOverview]);

  // Live SSE subscription for the selected order
  useEffect(() => {
    if (!adminToken || !selectedOrderId) {
      setSseSnapshot(null);
      return;
    }

    const es = new EventSource(
      `/api/orders/${selectedOrderId}/track?token=${encodeURIComponent(adminToken)}`
    );

    es.addEventListener('snapshot', (ev) => {
      const data = JSON.parse((ev as MessageEvent<string>).data) as TrackingSnapshot;
      setSseSnapshot(data);
    });

    es.addEventListener('rider_location', (ev) => {
      const data = JSON.parse((ev as MessageEvent<string>).data) as {
        lat: number;
        lng: number;
        speed_mps: number;
        ts: number;
      };
      setSseSnapshot((prev) =>
        prev
          ? {
              ...prev,
              rider_location: {
                lat: data.lat,
                lng: data.lng,
                speed_mps: data.speed_mps,
                updated_at: new Date(data.ts).toISOString(),
              },
            }
          : prev
      );
    });

    es.addEventListener('eta', (ev) => {
      const eta = JSON.parse((ev as MessageEvent<string>).data) as TrackingSnapshot['eta'];
      setSseSnapshot((prev) => (prev ? { ...prev, eta } : prev));
    });

    es.addEventListener('status', () => {
      void refreshOverview();
    });

    es.addEventListener('rider_assigned', () => {
      void refreshOverview();
    });

    return () => {
      es.close();
    };
  }, [adminToken, selectedOrderId, refreshOverview]);

  // Keep seeded eval riders online and gently moving on the map
  useEffect(() => {
    if (!evalActors || evalActors.riders.length === 0) return;
    const timer = setInterval(() => {
      const ovRiders = snapshot?.riders ?? [];
      evalActors.riders.forEach((actor, idx) => {
        const current = ovRiders.find((r) => r.id === actor.id);
        const baseLat = current?.lat ?? 12.9716 + ((idx % 3) - 1) * 0.004;
        const baseLng = current?.lng ?? 77.5946 + (Math.floor(idx / 3) - 1) * 0.004;
        void api
          .pingRiderLocation(
            actor.token,
            actor.id,
            baseLat + (Math.random() - 0.5) * 0.0008,
            baseLng + (Math.random() - 0.5) * 0.0008
          )
          .catch(() => {});
      });
    }, 15000);
    return () => clearInterval(timer);
  }, [evalActors, snapshot?.riders]);

  const handleSeedFleet = async () => {
    const seeded = await api.seedEvalActors({
      riders: 8,
      restaurants: 2,
      customers: 2,
      near: { lat: 12.9716, lng: 77.5946 },
      rider_capacity: 2,
    });
    setEvalActors((prev) =>
      prev
        ? {
            riders: [...prev.riders, ...seeded.riders],
            restaurants: [...prev.restaurants, ...seeded.restaurants],
            customers: [...prev.customers, ...seeded.customers],
          }
        : seeded
    );
    await refreshOverview();
  };

  const handleCreateOrder = async (payload: {
    restaurantId: string;
    itemName: string;
    qty: number;
    price: number;
    payImmediately: boolean;
  }) => {
    const customer = evalActors?.customers[0];
    if (!customer) throw new Error('Seed fleet first to get a customer token');
    const created = await api.createOrder(
      customer.token,
      `ui-${Date.now()}-${Math.random()}`,
      {
        restaurant_id: payload.restaurantId,
        items: [{ name: payload.itemName, qty: payload.qty, price: payload.price }],
        delivery: {
          lat: 12.9716 + (Math.random() - 0.5) * 0.012,
          lng: 77.5946 + (Math.random() - 0.5) * 0.012,
        },
      }
    );
    if (payload.payImmediately) {
      await api.mockPayOrder(customer.token, created.id);
    }
    setSelectedOrderId(created.id);
    await refreshOverview();
  };

  const handleOrderAction = async (order: OverviewOrder, action: string) => {
    if (action === 'PAY') {
      const cust = evalActors?.customers.find((c) => c.id === order.customer_id);
      if (cust) await api.mockPayOrder(cust.token, order.id);
    } else if (action === 'ACCEPTED' || action === 'READY') {
      const rest = evalActors?.restaurants.find((r) => r.id === order.restaurant_id);
      if (rest) await api.updateOrderStatus(rest.token, order.id, action);
    } else if (action === 'PICKED_UP' || action === 'DELIVERED') {
      const rider = evalActors?.riders.find((r) => r.id === order.rider_id);
      if (rider) await api.updateOrderStatus(rider.token, order.id, action);
    }
    await refreshOverview();
  };

  const handleAcceptPendingOffer = async (orderId: string) => {
    if (!evalActors) return;
    for (const r of evalActors.riders) {
      const res = await api.getRiderOffers(r.token, r.id);
      const match = res.offers.find((o) => o.order_id === orderId);
      if (match) {
        await api.acceptRiderOffer(r.token, r.id, match.offer_id);
        await refreshOverview();
        return;
      }
    }
  };

  const handlePingRider = async (rider: OverviewRider) => {
    const actor = evalActors?.riders.find((r) => r.id === rider.id);
    if (!actor) return;
    const baseLat = rider.lat ?? 12.9716;
    const baseLng = rider.lng ?? 77.5946;
    await api.pingRiderLocation(
      actor.token,
      rider.id,
      baseLat + (Math.random() - 0.5) * 0.002,
      baseLng + (Math.random() - 0.5) * 0.002
    );
    await refreshOverview();
  };

  return (
    <div className="app-frame">
      <div className="app-shell">
        <NavigationRail active={page} onSelect={setPage} />
        <main className="workspace">
          {page === 'dispatch' && (
            <DispatchPage
              snapshot={snapshot}
              evalActors={evalActors}
              connState={connState}
              lastUpdated={lastUpdated}
              selectedOrderId={selectedOrderId}
              selectedRiderId={selectedRiderId}
              sseSnapshot={sseSnapshot}
              onSelectOrder={(id) => {
                setSelectedOrderId(id);
                setSelectedRiderId(null);
              }}
              onSelectRider={(id) => {
                setSelectedRiderId(id);
                const riderOrder =
                  snapshot?.orders.find(
                    (o) =>
                      o.rider_id === id &&
                      o.status !== 'DELIVERED' &&
                      o.status !== 'CANCELLED'
                  ) ?? snapshot?.orders.find((o) => o.rider_id === id);
                if (riderOrder) {
                  setSelectedOrderId(riderOrder.id);
                }
              }}
              onSeedFleet={handleSeedFleet}
              onOpenNewOrder={() => setShowOrderModal(true)}
              onOrderAction={handleOrderAction}
              onAcceptPendingOffer={handleAcceptPendingOffer}
              onPingRider={handlePingRider}
            />
          )}

          {page === 'orders' && (
            <OrdersPage
              orders={snapshot?.orders ?? []}
              onSelectOrder={(id) => {
                setSelectedOrderId(id);
                setPage('dispatch');
              }}
              onOpenNewOrder={() => setShowOrderModal(true)}
            />
          )}

          {page === 'riders' && (
            <RidersPage
              riders={snapshot?.riders ?? []}
              evalActors={evalActors}
              onPingRider={handlePingRider}
            />
          )}

          {page === 'payments' && (
            <PaymentsPage
              orders={snapshot?.orders ?? []}
              webhooks={snapshot?.webhooks ?? []}
            />
          )}

          {page === 'support' && (
            <SupportPage
              orders={snapshot?.orders ?? []}
              adminToken={adminToken}
            />
          )}

          {page === 'analytics' && (
            <AnalyticsPage
              invariants={snapshot?.invariants ?? null}
              orders={snapshot?.orders ?? []}
              delays={delays}
            />
          )}

          {page === 'settings' && (
            <SettingsPage
              health={health}
              evalActors={evalActors}
              onSeedFleet={handleSeedFleet}
            />
          )}
        </main>
      </div>

      {showOrderModal && (
        <CreateOrderModal
          restaurants={snapshot?.restaurants ?? []}
          hasCustomerToken={(evalActors?.customers.length ?? 0) > 0}
          onClose={() => setShowOrderModal(false)}
          onSubmit={handleCreateOrder}
        />
      )}
    </div>
  );
}
