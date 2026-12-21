import { useState } from 'react';
import { Plus, Search } from 'lucide-react';
import type { OverviewOrder } from '../types.ts';
import { OrderStatusChip } from '../components/StatusChip.tsx';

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

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ position: 'relative', width: 280 }}>
          <Search
            size={16}
            style={{
              position: 'absolute',
              left: 12,
              top: 12,
              color: 'var(--text-muted)',
            }}
          />
          <input
            className="input"
            style={{ paddingLeft: 36 }}
            placeholder="Filter by order or rider ID..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <select
          className="select"
          style={{ width: 180 }}
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
        >
          <option value="ALL">All Statuses</option>
          <option value="PLACED">PLACED</option>
          <option value="ACCEPTED">ACCEPTED</option>
          <option value="READY">READY</option>
          <option value="PICKED_UP">PICKED_UP</option>
          <option value="DELIVERED">DELIVERED</option>
          <option value="CANCELLED">CANCELLED</option>
        </select>
      </div>

      <div className="data-table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Order ID</th>
              <th>Status</th>
              <th>Payment</th>
              <th>Rider</th>
              <th style={{ textAlign: 'right' }}>Total</th>
              <th>Created</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={6} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 24 }}>
                  No matching orders found.
                </td>
              </tr>
            ) : (
              rows.map((o) => (
                <tr key={o.id} onClick={() => onSelectOrder(o.id)}>
                  <td className="mono">{o.id.slice(0, 12)}</td>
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
                      {o.payment_status}
                    </span>
                  </td>
                  <td className="mono">
                    {o.rider_id ? o.rider_id.slice(0, 8) : '—'}
                  </td>
                  <td className="tabular-nums" style={{ textAlign: 'right', fontWeight: 600 }}>
                    ₹{o.total}
                  </td>
                  <td className="mono" style={{ color: 'var(--text-muted)' }}>
                    {new Date(o.created_at).toLocaleTimeString()}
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
