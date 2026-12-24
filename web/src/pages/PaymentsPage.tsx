import { ShieldCheck, Lock, CheckCircle2 } from 'lucide-react';
import type { OverviewOrder } from '../types.ts';

export function PaymentsPage({
  orders,
  webhooks,
}: {
  orders: OverviewOrder[];
  webhooks: Array<{ event_id: string; received_at: string }>;
}) {
  const paidOrders = orders.filter((o) => o.payment_status === 'PAID');
  const pendingOrders = orders.filter((o) => o.payment_status === 'PENDING');
  const refundOrders = orders.filter(
    (o) => o.payment_status === 'REFUND_REQUIRED'
  );
  const totalPaidAmount = paidOrders.reduce((sum, o) => sum + o.total, 0);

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
            {paidOrders.length}
          </span>
        </div>
        <div className="metric-card">
          <span className="kpi-label">Pending Payment</span>
          <span className="metric-value" style={{ color: 'var(--warning)' }}>
            {pendingOrders.length}
          </span>
        </div>
        <div className="metric-card">
          <span className="kpi-label">Refund Flagged</span>
          <span
            className="metric-value"
            style={{
              color:
                refundOrders.length > 0 ? 'var(--error)' : 'var(--text-muted)',
            }}
          >
            {refundOrders.length}
          </span>
        </div>
        <div className="metric-card">
          <span className="kpi-label">Captured Revenue</span>
          <span className="metric-value">₹{totalPaidAmount.toLocaleString()}</span>
        </div>
      </div>

      <div
        className="panel"
        style={{
          padding: '14px 18px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Lock size={16} color="var(--success)" />
          <div>
            <div style={{ fontWeight: 600, fontSize: 13 }}>
              Replay & Signature Guard Enabled
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              ±300s timestamp window · `webhook_events` primary-key deduplication · exact amount verification
            </div>
          </div>
        </div>
        <span className="chip chip-info">Idempotent 200 Replay</span>
      </div>

      <div className="data-table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Webhook Event ID</th>
              <th>Verification</th>
              <th>Replay Guard</th>
              <th>Received At</th>
            </tr>
          </thead>
          <tbody>
            {webhooks.length === 0 ? (
              <tr>
                <td
                  colSpan={4}
                  style={{
                    textAlign: 'center',
                    color: 'var(--text-muted)',
                    padding: 28,
                  }}
                >
                  No verified webhook events recorded yet.
                </td>
              </tr>
            ) : (
              webhooks.map((w) => (
                <tr key={w.event_id}>
                  <td className="mono" style={{ fontWeight: 600 }}>
                    {w.event_id}
                  </td>
                  <td>
                    <span className="chip chip-success">
                      <CheckCircle2 size={12} />
                      HMAC Verified
                    </span>
                  </td>
                  <td className="mono" style={{ color: 'var(--text-secondary)' }}>
                    Deduplicated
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
