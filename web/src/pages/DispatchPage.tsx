import { useState } from 'react';
import {
  Search,
  Plus,
  Sparkles,
  Navigation,
  PanelLeft,
  PanelRight,
  Maximize2,
  X,
} from 'lucide-react';
import type {
  EvalActorsResult,
  OverviewOrder,
  OverviewRider,
  OverviewSnapshot,
  TrackingSnapshot,
} from '../types.ts';
import { LiveBadge, type ConnectionState } from '../components/LiveBadge.tsx';
import { MapCanvas } from '../components/MapCanvas.tsx';
import { OrderStatusChip, RiderStatusChip } from '../components/StatusChip.tsx';
import { StopTimeline } from '../components/StopTimeline.tsx';

type FleetTab = 'all' | 'active' | 'delayed' | 'idle';

export function DispatchPage({
  snapshot,
  evalActors,
  connState,
  lastUpdated,
  selectedOrderId,
  selectedRiderId,
  sseSnapshot,
  onSelectOrder,
  onSelectRider,
  onSeedFleet,
  onOpenNewOrder,
  onOrderAction,
  onAcceptPendingOffer,
  onPingRider,
}: {
  snapshot: OverviewSnapshot | null;
  evalActors: EvalActorsResult | null;
  connState: ConnectionState;
  lastUpdated: Date | null;
  selectedOrderId: string | null;
  selectedRiderId: string | null;
  sseSnapshot: TrackingSnapshot | null;
  onSelectOrder: (id: string | null) => void;
  onSelectRider: (id: string | null) => void;
  onSeedFleet: () => Promise<void>;
  onOpenNewOrder: () => void;
  onOrderAction: (order: OverviewOrder, action: string) => Promise<void>;
  onAcceptPendingOffer: (orderId: string) => Promise<void>;
  onPingRider: (rider: OverviewRider) => Promise<void>;
}) {
  const [tab, setTab] = useState<FleetTab>('all');
  const [query, setQuery] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [showQueue, setShowQueue] = useState(true);
  const [showDetail, setShowDetail] = useState(true);

  const orders = snapshot?.orders ?? [];
  const riders = snapshot?.riders ?? [];
  const invariants = snapshot?.invariants;

  const selectedOrder =
    selectedOrderId ? orders.find((o) => o.id === selectedOrderId) ?? null : null;
  const selectedRider =
    riders.find((r) => r.id === (selectedRiderId ?? selectedOrder?.rider_id)) ??
    null;

  const deliveredCount = orders.filter((o) => o.status === 'DELIVERED').length;
  const activeCount = orders.filter(
    (o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED'
  ).length;
  const stuckCount = Math.min(orders.length, invariants?.stuck_ready_orders ?? 0);
  const onTimePct =
    orders.length === 0
      ? '100%'
      : `${Math.max(0, Math.round(((orders.length - stuckCount) / orders.length) * 100))}%`;

  const filteredOrders = orders.filter((o) => {
    if (query.trim()) {
      const q = query.trim().toLowerCase();
      if (
        !o.id.toLowerCase().includes(q) &&
        !(o.rider_id ?? '').toLowerCase().includes(q)
      ) {
        return false;
      }
    }
    if (tab === 'active') {
      return o.status !== 'DELIVERED' && o.status !== 'CANCELLED';
    }
    if (tab === 'delayed') {
      return (
        o.status === 'READY' &&
        !o.rider_id &&
        Date.now() - new Date(o.created_at).getTime() > 60_000
      );
    }
    if (tab === 'idle') {
      return o.status === 'PLACED' || o.status === 'DELIVERED';
    }
    return true;
  });

  const runAction = async (label: string, fn: () => Promise<void>) => {
    setBusyAction(label);
    setActionError(null);
    try {
      await fn();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Action failed');
    } finally {
      setBusyAction(null);
    }
  };

  const etaMin = sseSnapshot?.eta
    ? Math.max(0, Math.round(sseSnapshot.eta.eta_seconds / 60))
    : selectedOrder?.status === 'DELIVERED'
      ? 0
      : null;

  const canControlCustomer = Boolean(
    selectedOrder &&
      evalActors?.customers.some((c) => c.id === selectedOrder.customer_id)
  );
  const canControlRestaurant = Boolean(
    selectedOrder &&
      evalActors?.restaurants.some((r) => r.id === selectedOrder.restaurant_id)
  );
  const canControlRider = Boolean(
    selectedOrder?.rider_id &&
      evalActors?.riders.some((r) => r.id === selectedOrder.rider_id)
  );

  const mapFocused = !showQueue && !showDetail;

  const toggleFocusMap = () => {
    if (mapFocused) {
      setShowQueue(true);
      setShowDetail(true);
    } else {
      setShowQueue(false);
      setShowDetail(false);
    }
  };

  return (
    <div
      className="dispatch-stage"
      data-queue-hidden={!showQueue}
      data-detail-hidden={!showDetail}
    >
      {/* Top Floating Toolbar */}
      <div className="top-toolbar">
        <div className="search-box">
          <Search size={16} />
          <input
            className="input"
            placeholder="Search order or rider ID..."
            aria-label="Search orders or riders"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        <div className="toolbar-pill">
          <div className="kpi-item">
            <span className="kpi-label">On-Time</span>
            <span className="kpi-val">{onTimePct}</span>
          </div>
          <div style={{ width: 1, height: 24, background: 'var(--border)' }} />
          <div className="kpi-item">
            <span className="kpi-label">Active / Done</span>
            <span className="kpi-val">
              {activeCount} / {deliveredCount}
            </span>
          </div>
          <div style={{ width: 1, height: 24, background: 'var(--border)' }} />
          <div className="kpi-item">
            <span className="kpi-label">Violations</span>
            <span
              className="kpi-val"
              style={{
                color:
                  (invariants?.total_violations ?? 0) === 0
                    ? 'var(--success)'
                    : 'var(--error)',
              }}
            >
              {invariants?.total_violations ?? 0}
            </span>
          </div>
        </div>

        <LiveBadge state={connState} lastUpdated={lastUpdated} />

        <div className="panel-toggle-group" aria-label="Panel visibility">
          <button
            type="button"
            className="panel-toggle-btn"
            data-active={showQueue}
            title={showQueue ? 'Hide Dispatch Queue' : 'Show Dispatch Queue'}
            onClick={() => setShowQueue((v) => !v)}
          >
            <PanelLeft size={14} />
            Queue
          </button>
          <button
            type="button"
            className="panel-toggle-btn"
            data-active={showDetail}
            title={showDetail ? 'Hide Route & Status' : 'Show Route & Status'}
            onClick={() => setShowDetail((v) => !v)}
          >
            <PanelRight size={14} />
            Details
          </button>
          <button
            type="button"
            className="panel-toggle-btn"
            data-active={mapFocused}
            title={mapFocused ? 'Restore panels' : 'Focus full map'}
            onClick={toggleFocusMap}
          >
            <Maximize2 size={13} />
            Map
          </button>
        </div>

        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
          <button
            type="button"
            className="btn btn-dark"
            disabled={busyAction === 'seed'}
            onClick={() => void runAction('seed', onSeedFleet)}
          >
            <Sparkles size={15} />
            {busyAction === 'seed' ? 'Seeding...' : 'Seed Fleet'}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={onOpenNewOrder}
          >
            <Plus size={16} />
            New Order
          </button>
        </div>
      </div>

      {/* Left Floating Fleet & Orders Panel */}
      {showQueue && (
        <aside className="panel fleet-panel" aria-label="Dispatch queue">
          <div className="panel-header">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <h2 className="panel-title">Dispatch Queue</h2>
              <span className="chip chip-idle">{filteredOrders.length}</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {(selectedOrderId || selectedRiderId) && (
                <button
                  type="button"
                  className="btn btn-subtle btn-sm"
                  style={{ minHeight: 26, padding: '0 9px', fontSize: 11.5 }}
                  title="Deselect order and view all orders on map"
                  onClick={() => {
                    onSelectOrder(null);
                    onSelectRider(null);
                  }}
                >
                  All Map
                </button>
              )}
              <button
                type="button"
                className="icon-btn"
                style={{ width: 28, height: 28 }}
                aria-label="Hide dispatch queue"
                title="Hide panel"
                onClick={() => setShowQueue(false)}
              >
                <X size={14} />
              </button>
            </div>
          </div>

          <div className="filter-tabs" role="tablist">
            {(['all', 'active', 'delayed', 'idle'] as FleetTab[]).map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={tab === t}
                className="tab-pill"
                onClick={() => setTab(t)}
              >
                {t[0]!.toUpperCase() + t.slice(1)}
              </button>
            ))}
          </div>

          <div className="fleet-list">
            {filteredOrders.length === 0 ? (
              <div
                style={{
                  padding: 20,
                  textAlign: 'center',
                  color: 'var(--text-muted)',
                  fontSize: 13,
                }}
              >
                No orders yet. Click <strong>Seed Fleet</strong> and{' '}
                <strong>New Order</strong> to launch a live dispatch.
              </div>
            ) : (
              filteredOrders.map((o) => {
                const isSel = selectedOrder?.id === o.id;
                const pct =
                  o.status === 'PLACED'
                    ? 20
                    : o.status === 'ACCEPTED'
                      ? 40
                      : o.status === 'READY'
                        ? 60
                        : o.status === 'PICKED_UP'
                          ? 80
                          : 100;
                const payCls =
                  o.payment_status === 'PAID'
                    ? 'chip-success'
                    : o.payment_status === 'REFUND_REQUIRED'
                      ? 'chip-error'
                      : 'chip-warning';
                return (
                  <button
                    key={o.id}
                    type="button"
                    className="fleet-row"
                    data-selected={isSel}
                    onClick={() => {
                      onSelectOrder(isSel ? null : o.id);
                      if (!isSel && !showDetail) setShowDetail(true);
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <div className="avatar-circle">
                          {o.id.slice(0, 2).toUpperCase()}
                        </div>
                        <div>
                          <div className="mono" style={{ fontWeight: 600 }}>
                            #{o.id.slice(0, 8)}
                          </div>
                          <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                            {o.rider_id
                              ? `Rider #${o.rider_id.slice(0, 6)}`
                              : 'Unassigned'}
                          </div>
                        </div>
                      </div>
                      <OrderStatusChip status={o.status} />
                    </div>

                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        fontSize: 11.5,
                      }}
                    >
                      <span className={`chip ${payCls}`} style={{ padding: '1px 7px', fontSize: 10.5 }}>
                        {o.payment_status}
                      </span>
                      <span className="tabular-nums" style={{ fontWeight: 600, color: 'var(--text)' }}>
                        ₹{o.total}
                      </span>
                    </div>

                    <div className="progress-track">
                      <div
                        className="progress-fill"
                        style={{
                          width: `${pct}%`,
                          background:
                            o.status === 'CANCELLED'
                              ? 'var(--error)'
                              : o.status === 'DELIVERED'
                                ? 'var(--success)'
                                : 'var(--primary)',
                        }}
                      />
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>
      )}

      {/* Interactive City Map */}
      <MapCanvas
        riders={riders}
        orders={orders}
        selectedOrder={selectedOrder}
        selectedRiderId={selectedRiderId}
        liveRiderPos={
          sseSnapshot?.rider_location
            ? {
                lat: sseSnapshot.rider_location.lat,
                lng: sseSnapshot.rider_location.lng,
              }
            : null
        }
        etaSeconds={sseSnapshot?.eta?.eta_seconds ?? null}
        onSelectOrder={onSelectOrder}
        onSelectRider={onSelectRider}
      />

      {/* Right Floating Route & Order Detail Panel */}
      {showDetail && (
        <aside className="panel detail-panel" aria-label="Order details">
          <div className="panel-header">
            <div>
              <div className="mono" style={{ color: 'var(--text-muted)' }}>
                {selectedOrder ? `#${selectedOrder.id.slice(0, 8)}` : 'No selection'}
              </div>
              <h2 className="panel-title">Route & Status</h2>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {selectedOrder && (
                <>
                  <OrderStatusChip status={selectedOrder.status} />
                  <button
                    type="button"
                    className="btn btn-subtle btn-sm"
                    style={{ minHeight: 26, padding: '0 8px', fontSize: 11 }}
                    title="Clear selection"
                    onClick={() => {
                      onSelectOrder(null);
                      onSelectRider(null);
                    }}
                  >
                    Clear
                  </button>
                </>
              )}
              <button
                type="button"
                className="icon-btn"
                style={{ width: 28, height: 28 }}
                aria-label="Hide order details"
                title="Hide panel"
                onClick={() => setShowDetail(false)}
              >
                <X size={14} />
              </button>
            </div>
          </div>

        {selectedOrder ? (
          <div
            style={{
              flex: 1,
              overflowY: 'auto',
              padding: 16,
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
            }}
          >
            {/* Prominent Tomato ETA */}
            <div
              style={{
                background: 'var(--primary-subtle)',
                border: '1px solid var(--primary-soft)',
                borderRadius: 'var(--radius-md)',
                padding: '10px 12px',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <div>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  Estimated Arrival
                </div>
                <div
                  className="tabular-nums"
                  style={{
                    fontFamily: 'var(--font-display)',
                    fontSize: 22,
                    fontWeight: 700,
                    color: 'var(--primary)',
                  }}
                >
                  {etaMin !== null ? `${etaMin} min` : 'Calculating'}
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  Payment
                </div>
                <span
                  className={`chip ${
                    selectedOrder.payment_status === 'PAID'
                      ? 'chip-success'
                      : 'chip-warning'
                  }`}
                >
                  {selectedOrder.payment_status}
                </span>
              </div>
            </div>

            {/* 3 Compact Metrics */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(3, 1fr)',
                gap: 8,
                paddingBottom: 12,
                borderBottom: '1px solid var(--border)',
              }}
            >
              <div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Load</div>
                <div className="tabular-nums" style={{ fontWeight: 700 }}>
                  {selectedRider
                    ? `${selectedRider.load}/${selectedRider.capacity}`
                    : '—'}
                </div>
              </div>
              <div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Speed</div>
                <div className="tabular-nums" style={{ fontWeight: 700 }}>
                  {selectedRider?.speed_mps
                    ? `${Math.round(selectedRider.speed_mps * 3.6)} km/h`
                    : '18 km/h'}
                </div>
              </div>
              <div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Total</div>
                <div className="tabular-nums" style={{ fontWeight: 700 }}>
                  ₹{selectedOrder.total}
                </div>
              </div>
            </div>

            {/* Rider Info */}
            {selectedRider && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <div className="avatar-circle">R</div>
                  <div>
                    <div className="mono">#{selectedRider.id.slice(0, 8)}</div>
                    <RiderStatusChip
                      online={selectedRider.online}
                      load={selectedRider.load}
                    />
                  </div>
                </div>
                {evalActors?.riders.some((r) => r.id === selectedRider.id) && (
                  <button
                    type="button"
                    className="btn btn-subtle btn-sm"
                    title="Send GPS ping"
                    onClick={() =>
                      void runAction('ping', () => onPingRider(selectedRider))
                    }
                  >
                    <Navigation size={13} />
                    Ping
                  </button>
                )}
              </div>
            )}

            {/* Stop Timeline */}
            <StopTimeline status={selectedOrder.status} />

            {/* Workflow Actions */}
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                marginTop: 'auto',
                paddingTop: 8,
                borderTop: '1px solid var(--border)',
              }}
            >
              {actionError && (
                <div
                  style={{
                    background: 'var(--error-soft)',
                    color: 'var(--error)',
                    borderRadius: 'var(--radius-sm)',
                    padding: '8px 10px',
                    fontSize: 12,
                    lineHeight: 1.4,
                  }}
                >
                  {actionError}
                </div>
              )}
              {selectedOrder.payment_status === 'PENDING' && canControlCustomer && (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void runAction('pay', () =>
                      onOrderAction(selectedOrder, 'PAY')
                    )
                  }
                >
                  {busyAction === 'pay' ? 'Signing Webhook...' : 'Pay Order (Mock)'}
                </button>
              )}

              {selectedOrder.status === 'PLACED' &&
                selectedOrder.payment_status === 'PAID' &&
                canControlRestaurant && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busyAction !== null}
                    onClick={() =>
                      void runAction('accept', () =>
                        onOrderAction(selectedOrder, 'ACCEPTED')
                      )
                    }
                  >
                    Accept Order (Restaurant)
                  </button>
                )}

              {selectedOrder.status === 'ACCEPTED' && canControlRestaurant && (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void runAction('ready', () =>
                      onOrderAction(selectedOrder, 'READY')
                    )
                  }
                >
                  Mark Ready & Dispatch
                </button>
              )}

              {selectedOrder.status === 'READY' &&
                !selectedOrder.rider_id &&
                (evalActors?.riders.length ?? 0) > 0 && (
                  <button
                    type="button"
                    className="btn btn-dark"
                    disabled={busyAction !== null}
                    onClick={() =>
                      void runAction('offer', () =>
                        onAcceptPendingOffer(selectedOrder.id)
                      )
                    }
                  >
                    Accept Pending Offer (Rider)
                  </button>
                )}

              {selectedOrder.status === 'READY' &&
                selectedOrder.rider_id &&
                canControlRider && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busyAction !== null}
                    onClick={() =>
                      void runAction('pickup', () =>
                        onOrderAction(selectedOrder, 'PICKED_UP')
                      )
                    }
                  >
                    Mark Picked Up
                  </button>
                )}

              {selectedOrder.status === 'PICKED_UP' && canControlRider && (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void runAction('deliver', () =>
                      onOrderAction(selectedOrder, 'DELIVERED')
                    )
                  }
                >
                  Mark Delivered
                </button>
              )}
            </div>
          </div>
        ) : (
          <div style={{ padding: 20, color: 'var(--text-muted)', fontSize: 13 }}>
            Select an order from the queue or map to inspect live tracking and actions.
          </div>
        )}
        </aside>
      )}
    </div>
  );
}
