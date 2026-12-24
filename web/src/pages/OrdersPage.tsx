import { useState } from 'react';
import { Plus, Search, ArrowUpRight, Package } from 'lucide-react';
import type { OverviewOrder } from '../types.ts';
import { OrderStatusChip } from '../components/StatusChip.tsx';

const STATUS_FILTERS = [
  'ALL',
  'PLACED',
  'ACCEPTED',
  'READY',
  'PICKED_UP',
  'DELIVERED',
  'CANCELLED',
] as const;

export function OrdersPage({
  orders,
  onSelectOrder,
  onOpenNewOrder,
}: {
  orders: OverviewOrder[];
  onSelectOrder: (orderId: string) => void;
  onOpenNewOrder: () => void;
}) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');

  const activeCount = orders.filter(
    (o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED'
  ).length;
  const deliveredCount = orders.filter((o) => o.status === 'DELIVERED').length;
  const cancelledCount = orders.filter((o) => o.status === 'CANCELLED').length;
  const grossVolume = orders
    .filter((o) => o.payment_status === 'PAID')
    .reduce((sum, o) => sum + o.total, 0);

  const rows = orders.filter((o) => {
    if (statusFilter !== 'ALL' && o.status !== statusFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return (
        o.id.toLowerCase().includes(q) ||
        (o.rider_id ?? '').toLowerCase().includes(q)
      );
    }
    return true;
  });

  return (
    <div className="page-scroll">
      <div className="page-header">
        <div>
          <h1 className="page-title">Orders</h1>
          <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
            Idempotent order ledger and live state-machine status
          </div>
        </div>
        <button type="button" className="btn btn-primary" onClick={onOpenNewOrder}>
          <Plus size={16} />
          New Order
        </button>
      </div>

      <div className="grid-cards">
        <div className="metric-card">
          <span className="kpi-label">Total Orders</span>
          <span className="metric-value">{orders.length}</span>
        </div>
        <div className="metric-card">
          <span className="kpi-label">Active In-Flight</span>
          <span className="metric-value" style={{ color: 'var(--primary)' }}>
            {activeCount}
          </span>
        </div>
        <div className="metric-card">
          <span className="kpi-label">Delivered</span>
          <span className="metric-value" style={{ color: 'var(--success)' }}>
            {deliveredCount}
          </span>
        </div>
        <div className="metric-card">
          <span className="kpi-label">Cancelled / Refunds</span>
          <span
            className="metric-value"
            style={{
              color: cancelledCount > 0 ? 'var(--error)' : 'var(--text-muted)',
            }}
          >
            {cancelledCount}
          </span>
        </div>
        <div className="metric-card">
          <span className="kpi-label">Paid Volume</span>
          <span className="metric-value">₹{grossVolume.toLocaleString()}</span>
        </div>
      </div>

      <div
        className="panel"
        style={{
          padding: '12px 14px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {STATUS_FILTERS.map((st) => {
            const active = statusFilter === st;
            return (
              <button
                key={st}
                type="button"
                className={`btn btn-sm ${active ? 'btn-dark' : 'btn-subtle'}`}
                style={{ minHeight: 30, fontSize: 12 }}
                onClick={() => setStatusFilter(st)}
              >
                {st === 'ALL' ? 'All' : st.replace('_', ' ')}
              </button>
            );
          })}
        </div>

        <div style={{ position: 'relative', width: 260 }}>
          <Search
            size={15}
            style={{
              position: 'absolute',
              left: 12,
              top: 12,
              color: 'var(--text-muted)',
            }}
          />
          <input
            className="input input-soft"
            style={{ paddingLeft: 34, minHeight: 36 }}
            placeholder="Search order or rider ID..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      <div className="data-table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Order ID</th>
              <th>Status</th>
              <th>Payment</th>
              <th>Assigned Rider</th>
              <th style={{ textAlign: 'right' }}>Total</th>
              <th>Created</th>
              <th style={{ textAlign: 'right' }}>Track</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td
                  colSpan={7}
                  style={{
                    textAlign: 'center',
                    color: 'var(--text-muted)',
                    padding: 32,
                  }}
                >
                  <Package
                    size={22}
                    style={{ opacity: 0.4, marginBottom: 6, display: 'block', marginInline: 'auto' }}
                  />
                  No matching orders found.
                </td>
              </tr>
            ) : (
              rows.map((o) => (
                <tr key={o.id} onClick={() => onSelectOrder(o.id)}>
                  <td className="mono" style={{ fontWeight: 600 }}>
                    #{o.id.slice(0, 10)}
                  </td>
                  <td>
                    <OrderStatusChip status={o.status} />
                  </td>
                  <td>
                    <span
                      className={`chip ${
                        o.payment_status === 'PAID'
                          ? 'chip-success'
                          : o.payment_status === 'REFUND_REQUIRED'
                            ? 'chip-error'
                            : 'chip-warning'
                      }`}
                    >
                      <span className="chip-dot" />
                      {o.payment_status}
                    </span>
                  </td>
                  <td className="mono">
                    {o.rider_id ? (
                      <span className="chip chip-idle">
                        #{o.rider_id.slice(0, 8)}
                      </span>
                    ) : (
                      <span style={{ color: 'var(--text-muted)' }}>Unassigned</span>
                    )}
                  </td>
                  <td
                    className="tabular-nums"
                    style={{ textAlign: 'right', fontWeight: 700 }}
                  >
                    ₹{o.total}
                  </td>
                  <td className="mono" style={{ color: 'var(--text-muted)' }}>
                    {new Date(o.created_at).toLocaleTimeString()}
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        fontSize: 12,
                        fontWeight: 600,
                        color: 'var(--primary)',
                      }}
                    >
                      Inspect
                      <ArrowUpRight size={13} />
                    </span>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
