import { ShieldCheck } from 'lucide-react';
import type { OverviewOrder } from '../types.ts';

export function PaymentsPage({
  orders,
  webhooks,
}: {
  orders: OverviewOrder[];
  webhooks: Array<{ event_id: string; received_at: string }>;
}) {
  const paidOrders = orders.filter((o) => o.payment_status === 'PAID').length;
  const pendingOrders = orders.filter((o) => o.payment_status === 'PENDING').length;

  return (
    <div className="page-scroll">
      <div className="page-header">
        <div>
          <h1 className="page-title">Payments & Webhooks</h1>
          <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
            HMAC-SHA256 verified webhook events with idempotent replay protection
          </div>
        </div>
        <span className="chip chip-success">
          <ShieldCheck size={14} />
          HMAC-SHA256 Active
        </span>
      </div>

      <div className="grid-cards">
        <div className="metric-card">
          <span className="kpi-label">Verified Webhooks</span>
          <span className="metric-value">{webhooks.length}</span>
        </div>
        <div className="metric-card">
          <span className="kpi-label">Paid Orders</span>
          <span className="metric-value" style={{ color: 'var(--success)' }}>
            {paidOrders}
          </span>
        </div>
        <div className="metric-card">
          <span className="kpi-label">Pending Payment</span>
          <span className="metric-value" style={{ color: 'var(--warning)' }}>
            {pendingOrders}
          </span>
        </div>
      </div>

      <div className="data-table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Webhook Event ID</th>
              <th>Verification</th>
              <th>Received At</th>
            </tr>
          </thead>
          <tbody>
            {webhooks.length === 0 ? (
              <tr>
                <td colSpan={3} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 24 }}>
                  No verified webhook events recorded yet.
                </td>
              </tr>
            ) : (
              webhooks.map((w) => (
                <tr key={w.event_id}>
                  <td className="mono">{w.event_id}</td>
                  <td>
                    <span className="chip chip-success">
                      <span className="chip-dot" />
                      Verified
                    </span>
                  </td>
                  <td className="mono" style={{ color: 'var(--text-muted)' }}>
                    {new Date(w.received_at).toLocaleString()}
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
