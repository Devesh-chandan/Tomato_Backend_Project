import { ShieldCheck, AlertTriangle } from 'lucide-react';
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

  const totalOrders = Math.max(1, orders.length);
  const criticalViolations =
    (invariants?.double_assigned_orders ?? 0) +
    (invariants?.over_capacity_riders ?? 0) +
    (invariants?.load_mismatch_riders ?? 0);

  return (
    <div className="page-scroll">
      <div className="page-header">
        <div>
          <h1 className="page-title">Analytics & Invariants</h1>
          <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
            Live PostgreSQL safety audit and active delay classifications
          </div>
        </div>
        <span
          className={`chip ${criticalViolations === 0 ? 'chip-success' : 'chip-error'}`}
        >
          {criticalViolations === 0 ? (
            <>
              <ShieldCheck size={14} />
              0 Safety Violations
            </>
          ) : (
            <>
              <AlertTriangle size={14} />
              {criticalViolations} Safety Violations
            </>
          )}
        </span>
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
        <h2 className="panel-title" style={{ marginBottom: 14 }}>
          Order Lifecycle Distribution
        </h2>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {Object.entries(counts).map(([status, count]) => {
            const pct = Math.round((count / totalOrders) * 100);
            const barColor =
              status === 'DELIVERED'
                ? 'var(--success)'
                : status === 'CANCELLED'
                  ? 'var(--error)'
                  : status === 'PICKED_UP'
                    ? 'var(--primary)'
                    : status === 'READY'
                      ? 'var(--assigned)'
                      : 'var(--info)';
            return (
              <div
                key={status}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '110px 1fr 64px',
                  alignItems: 'center',
                  gap: 12,
                }}
              >
                <span className="mono" style={{ fontSize: 12, fontWeight: 600 }}>
                  {status}
                </span>
                <div
                  style={{
                    height: 8,
                    background: 'var(--canvas)',
                    borderRadius: 999,
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      width: `${pct}%`,
                      height: '100%',
                      background: barColor,
                      borderRadius: 999,
                      transition: 'width 250ms ease',
                    }}
                  />
                </div>
                <span
                  className="tabular-nums"
                  style={{ textAlign: 'right', fontWeight: 700, fontSize: 13 }}
                >
                  {count} ({pct}%)
                </span>
              </div>
            );
          })}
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
                <td
                  colSpan={3}
                  style={{
                    textAlign: 'center',
                    color: 'var(--text-muted)',
                    padding: 28,
                  }}
                >
                  No active delays detected.
                </td>
              </tr>
            ) : (
              delays.map((d) => (
                <tr key={d.order_id}>
                  <td className="mono" style={{ fontWeight: 600 }}>
                    #{d.order_id.slice(0, 12)}
                  </td>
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
