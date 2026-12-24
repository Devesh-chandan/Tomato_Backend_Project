import { useCallback, useEffect, useRef, useState } from 'react';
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
  const ridersRef = useRef<OverviewRider[]>([]);
  ridersRef.current = snapshot?.riders ?? [];
  const ordersRef = useRef<OverviewOrder[]>([]);
  ordersRef.current = snapshot?.orders ?? [];
  const hasAutoSelectedRef = useRef(false);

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
      if (!hasAutoSelectedRef.current && ov.orders[0]) {
        hasAutoSelectedRef.current = true;
        setSelectedOrderId((prev) => prev ?? ov.orders[0]?.id ?? null);
      }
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

  // Keep seeded eval riders online and smoothly moving toward their targets every 2.5s
  useEffect(() => {
    if (!evalActors || evalActors.riders.length === 0) return;
    const pingAll = () => {
      const ovRiders = ridersRef.current;
      const ovOrders = ordersRef.current;
      evalActors.riders.forEach((actor, idx) => {
        const current = ovRiders.find((r) => r.id === actor.id);
        const baseLat = current?.lat ?? 12.9716 + ((idx % 3) - 1) * 0.004;
        const baseLng = current?.lng ?? 77.5946 + (Math.floor(idx / 3) - 1) * 0.004;

        const activeOrder = ovOrders.find(
          (o) =>
            o.rider_id === actor.id &&
            o.status !== 'DELIVERED' &&
            o.status !== 'CANCELLED'
        );

        let nextLat = baseLat;
        let nextLng = baseLng;

        if (activeOrder) {
          const targetLat =
            activeOrder.status === 'PICKED_UP' && activeOrder.drop_lat !== null
              ? activeOrder.drop_lat
              : activeOrder.rest_lat;
          const targetLng =
            activeOrder.status === 'PICKED_UP' && activeOrder.drop_lng !== null
              ? activeOrder.drop_lng
              : activeOrder.rest_lng;
          const dLat = targetLat - baseLat;
          const dLng = targetLng - baseLng;
          const dist = Math.hypot(dLat, dLng);
          if (dist > 0.00025) {
            const step = Math.min(0.00035, dist * 0.25);
            nextLat = baseLat + (dLat / dist) * step;
            nextLng = baseLng + (dLng / dist) * step;
          }
        } else {
          // Gentle cruise for free riders
          const angle = Date.now() / 8000 + idx * 1.1;
          nextLat = baseLat + Math.cos(angle) * 0.00018;
          nextLng = baseLng + Math.sin(angle) * 0.00018;
        }

        void api
          .pingRiderLocation(actor.token, actor.id, nextLat, nextLng)
          .catch(() => {});
      });
    };
    const timer = setInterval(pingAll, 2500);
    return () => clearInterval(timer);
  }, [evalActors]);

  const handleSeedFleet = async () => {
    const seeded = await api.seedEvalActors({
      riders: 10,
      restaurants: 3,
      customers: 3,
      near: { lat: 12.9716, lng: 77.5946 },
      rider_capacity: 2,
    });

    // Spread first 8 riders across Bengaluru central so they are distinct and online
    const offsets: Array<[number, number]> = [
      [0.0025, -0.003],
      [-0.002, 0.0035],
      [0.0038, 0.002],
      [-0.0035, -0.0025],
      [0.0012, 0.0052],
      [-0.0045, 0.001],
      [0.0048, -0.0015],
      [-0.001, -0.005],
    ];
    await Promise.all(
      seeded.riders.slice(0, 8).map((r, idx) => {
        const [dLat, dLng] = offsets[idx] ?? [0, 0];
        return api
          .pingRiderLocation(r.token, r.id, 12.9716 + dLat, 77.5946 + dLng)
          .catch(() => {});
      })
    );

    const r0 = seeded.restaurants[0];
    const r1 = seeded.restaurants[1] ?? r0;
    const r2 = seeded.restaurants[2] ?? r0;
    const c0 = seeded.customers[0];
    const c1 = seeded.customers[1] ?? c0;
    const c2 = seeded.customers[2] ?? c0;

    if (r0 && r1 && r2 && c0 && c1 && c2) {
      const makeOrder = async (
        cust: { id: string; token: string },
        restId: string,
        item: { name: string; qty: number; price: number },
        dLat: number,
        dLng: number
      ) =>
        api.createOrder(cust.token, `seed-${Date.now()}-${Math.random()}`, {
          restaurant_id: restId,
          items: [item],
          delivery: { lat: 12.9716 + dLat, lng: 77.5946 + dLng },
        });

      const acceptFirstOfferForOrder = async (orderId: string) => {
        for (const rider of seeded.riders.slice(0, 8)) {
          const res = await api.getRiderOffers(rider.token, rider.id);
          const match = res.offers.find((o) => o.order_id === orderId);
          if (match) {
            await api.acceptRiderOffer(rider.token, rider.id, match.offer_id);
            return rider;
          }
        }
        return null;
      };

      try {
        // 1. In-Transit (PICKED_UP) — active rider moving with live route
        const oTransit = await makeOrder(c0, r0.id, { name: 'Hyderabadi Biryani', qty: 2, price: 320 }, 0.006, 0.007);
        await api.mockPayOrder(c0.token, oTransit.id);
        await api.updateOrderStatus(r0.token, oTransit.id, 'ACCEPTED');
        await api.updateOrderStatus(r0.token, oTransit.id, 'READY');
        const transitRider = await acceptFirstOfferForOrder(oTransit.id);
        if (transitRider) {
          await api.updateOrderStatus(transitRider.token, oTransit.id, 'PICKED_UP');
        }

        // 2. Assigned READY — rider accepted offer, heading to pickup
        const oAssigned = await makeOrder(c1, r1.id, { name: 'Masala Dosa Combo', qty: 2, price: 180 }, -0.005, 0.006);
        await api.mockPayOrder(c1.token, oAssigned.id);
        await api.updateOrderStatus(r1.token, oAssigned.id, 'ACCEPTED');
        await api.updateOrderStatus(r1.token, oAssigned.id, 'READY');
        await acceptFirstOfferForOrder(oAssigned.id);

        // 3. Unassigned READY — waiting dispatch / pending offer (worst-case delay test)
        const oReady = await makeOrder(c2, r2.id, { name: 'Paneer Tikka Bowl', qty: 1, price: 290 }, 0.005, -0.006);
        await api.mockPayOrder(c2.token, oReady.id);
        await api.updateOrderStatus(r2.token, oReady.id, 'ACCEPTED');
        await api.updateOrderStatus(r2.token, oReady.id, 'READY');

        // 4. ACCEPTED — preparing at restaurant
        const oAccepted = await makeOrder(c0, r0.id, { name: 'Butter Chicken Meal', qty: 1, price: 410 }, -0.006, -0.004);
        await api.mockPayOrder(c0.token, oAccepted.id);
        await api.updateOrderStatus(r0.token, oAccepted.id, 'ACCEPTED');

        // 5. PLACED + PAID — awaiting restaurant acceptance
        const oPaid = await makeOrder(c1, r1.id, { name: 'Filter Coffee & Vada', qty: 3, price: 95 }, 0.003, 0.004);
        await api.mockPayOrder(c1.token, oPaid.id);

        // 6. PLACED + PENDING — unpaid order (tests mock payment + webhook)
        await makeOrder(c2, r2.id, { name: 'Truffle Fries', qty: 1, price: 220 }, -0.003, 0.002);

        // 7. DELIVERED — completed lifecycle
        const oDelivered = await makeOrder(c0, r0.id, { name: 'Veg Thali', qty: 1, price: 260 }, 0.004, 0.003);
        await api.mockPayOrder(c0.token, oDelivered.id);
        await api.updateOrderStatus(r0.token, oDelivered.id, 'ACCEPTED');
        await api.updateOrderStatus(r0.token, oDelivered.id, 'READY');
        const delivRider = await acceptFirstOfferForOrder(oDelivered.id);
        if (delivRider) {
          await api.updateOrderStatus(delivRider.token, oDelivered.id, 'PICKED_UP');
          await api.updateOrderStatus(delivRider.token, oDelivered.id, 'DELIVERED');
        }

        // 8. CANCELLED after payment — worst-case refund-flagged scenario
        const oCancelled = await makeOrder(c1, r1.id, { name: 'Cold Brew & Croissant', qty: 2, price: 240 }, -0.004, -0.005);
        await api.mockPayOrder(c1.token, oCancelled.id);
        await api.updateOrderStatus(c1.token, oCancelled.id, 'CANCELLED');

        setSelectedOrderId(oTransit.id);
      } catch {
        // Keep seeded actors even if a scenario step is skipped
      }
    }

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
    if (!evalActors || evalActors.riders.length === 0) {
      throw new Error('Seed fleet first so rider tokens are available.');
    }

    const findAndAccept = async (): Promise<boolean> => {
      const results = await Promise.all(
        evalActors.riders.map(async (r) => {
          try {
            const res = await api.getRiderOffers(r.token, r.id);
            const match = res.offers.find((o) => o.order_id === orderId);
            return match ? { rider: r, offerId: match.offer_id } : null;
          } catch {
            return null;
          }
        })
      );
      const hit = results.find((x) => x !== null);
      if (!hit) return false;
      await api.acceptRiderOffer(hit.rider.token, hit.rider.id, hit.offerId);
      await refreshOverview();
      return true;
    };

    if (await findAndAccept()) return;

    // Wait briefly for worker dispatch / sweeper and retry once
    await new Promise((resolve) => setTimeout(resolve, 1200));
    if (await findAndAccept()) return;

    throw new Error(
      'No pending offer on your seeded riders yet (worker may still be retrying or order belongs to an older session).'
    );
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
                hasAutoSelectedRef.current = true;
                setSelectedOrderId(id);
                setSelectedRiderId(null);
              }}
              onSelectRider={(id) => {
                setSelectedRiderId(id);
                if (!id) return;
                const riderOrder =
                  snapshot?.orders.find(
                    (o) =>
                      o.rider_id === id &&
                      o.status !== 'DELIVERED' &&
                      o.status !== 'CANCELLED'
                  ) ?? snapshot?.orders.find((o) => o.rider_id === id);
                if (riderOrder) {
                  hasAutoSelectedRef.current = true;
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
