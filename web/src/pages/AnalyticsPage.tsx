import type { InvariantsReport, OverviewOrder } from '../types.ts';

export function AnalyticsPage({
  invariants,
  orders,
  delays,
}: {
  invariants: InvariantsReport | null;
  orders: OverviewOrder[];
  delays: Array<{ order_id: string; status: string; delay_reason: string }>;
}) {
  const counts = {
    PLACED: orders.filter((o) => o.status === 'PLACED').length,
    ACCEPTED: orders.filter((o) => o.status === 'ACCEPTED').length,
    READY: orders.filter((o) => o.status === 'READY').length,
    PICKED_UP: orders.filter((o) => o.status === 'PICKED_UP').length,
    DELIVERED: orders.filter((o) => o.status === 'DELIVERED').length,
    CANCELLED: orders.filter((o) => o.status === 'CANCELLED').length,
  };

  return (
    <div className="page-scroll">
      <div className="page-header">
        <div>
          <h1 className="page-title">Analytics & Invariants</h1>
          <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
            Live PostgreSQL safety audit and active delay classifications
          </div>
        </div>
      </div>

      <div className="grid-cards">
        <div className="metric-card">
          <span className="kpi-label">Double Assigned Orders</span>
          <span
            className="metric-value"
            style={{
              color:
                (invariants?.double_assigned_orders ?? 0) === 0
                  ? 'var(--success)'
                  : 'var(--error)',
            }}
          >
            {invariants?.double_assigned_orders ?? 0}
          </span>
        </div>
        <div className="metric-card">
          <span className="kpi-label">Over-Capacity Riders</span>
          <span
            className="metric-value"
            style={{
              color:
                (invariants?.over_capacity_riders ?? 0) === 0
                  ? 'var(--success)'
                  : 'var(--error)',
            }}
          >
            {invariants?.over_capacity_riders ?? 0}
          </span>
        </div>
        <div className="metric-card">
          <span className="kpi-label">Load Mismatch Riders</span>
          <span
            className="metric-value"
            style={{
              color:
                (invariants?.load_mismatch_riders ?? 0) === 0
                  ? 'var(--success)'
                  : 'var(--error)',
            }}
          >
            {invariants?.load_mismatch_riders ?? 0}
          </span>
        </div>
        <div className="metric-card">
          <span className="kpi-label">Stuck Ready Orders</span>
          <span
            className="metric-value"
            style={{
              color:
                (invariants?.stuck_ready_orders ?? 0) === 0
                  ? 'var(--success)'
                  : 'var(--warning)',
            }}
          >
            {invariants?.stuck_ready_orders ?? 0}
          </span>
        </div>
      </div>

      <div className="panel" style={{ padding: 18 }}>
        <h2 className="panel-title" style={{ marginBottom: 12 }}>
          Order Status Breakdown
        </h2>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          {Object.entries(counts).map(([k, v]) => (
            <div
              key={k}
              style={{
                background: 'var(--canvas)',
                border: '1px solid var(--border)',
                borderRadius: 12,
                padding: '10px 16px',
                minWidth: 120,
              }}
            >
              <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>
                {k}
              </div>
              <div className="metric-value" style={{ fontSize: 20 }}>
                {v}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="data-table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Delayed Order</th>
              <th>Status</th>
              <th>Classified Reason</th>
            </tr>
          </thead>
          <tbody>
            {delays.length === 0 ? (
              <tr>
                <td colSpan={3} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 24 }}>
                  No active delays detected.
                </td>
              </tr>
            ) : (
              delays.map((d) => (
                <tr key={d.order_id}>
                  <td className="mono">{d.order_id.slice(0, 12)}</td>
                  <td>{d.status}</td>
                  <td>
                    <span className="chip chip-warning">{d.delay_reason}</span>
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
