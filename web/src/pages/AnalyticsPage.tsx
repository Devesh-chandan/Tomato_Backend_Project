import { useMemo, useState } from 'react';
import {
  ShieldCheck,
  AlertTriangle,
  Clock,
  Activity,
  CheckCircle2,
  Users,
  Wallet,
} from 'lucide-react';
import type {
  InvariantsReport,
  OrderStatus,
  OverviewOrder,
} from '../types.ts';
import { OrderStatusChip } from '../components/StatusChip.tsx';

const STATUS_META: ReadonlyArray<{
  status: OrderStatus;
  label: string;
  color: string;
}> = [
  { status: 'PLACED', label: 'Placed', color: '#2463A5' },
  { status: 'ACCEPTED', label: 'Accepted', color: '#986000' },
  { status: 'READY', label: 'Ready', color: '#7353B6' },
  { status: 'PICKED_UP', label: 'In Transit', color: '#F04416' },
  { status: 'DELIVERED', label: 'Delivered', color: '#147D64' },
  { status: 'CANCELLED', label: 'Cancelled', color: '#C62F35' },
];

const KNOWN_STATUSES: ReadonlySet<string> = new Set(
  STATUS_META.map((m) => m.status)
);

const DONUT_RADIUS = 64;
const DONUT_CIRCUMFERENCE = 2 * Math.PI * DONUT_RADIUS;

export function AnalyticsPage({
  invariants,
  orders,
  delays,
}: {
  invariants: InvariantsReport | null;
  orders: OverviewOrder[];
  delays: Array<{ order_id: string; status: string; delay_reason: string }>;
}) {
  const [hoveredStatus, setHoveredStatus] = useState<OrderStatus | null>(null);

  const counts = useMemo(() => {
    const map: Record<OrderStatus, number> = {
      PLACED: 0,
      ACCEPTED: 0,
      READY: 0,
      PICKED_UP: 0,
      DELIVERED: 0,
      CANCELLED: 0,
    };
    for (const o of orders) {
      map[o.status] += 1;
    }
    return map;
  }, [orders]);

  const totalRaw = orders.length;
  const totalOrders = Math.max(1, totalRaw);
  const deliveredPct =
    totalRaw > 0 ? Math.round((counts.DELIVERED / totalRaw) * 100) : 0;
  const activeInFlight =
    counts.PLACED + counts.ACCEPTED + counts.READY + counts.PICKED_UP;

  const criticalViolations =
    (invariants?.double_assigned_orders ?? 0) +
    (invariants?.over_capacity_riders ?? 0) +
    (invariants?.load_mismatch_riders ?? 0);

  const donutSegments = useMemo(() => {
    let offset = 0;
    return STATUS_META.map((meta) => {
      const value = counts[meta.status];
      const fraction = totalRaw > 0 ? value / totalRaw : 0;
      const length = fraction * DONUT_CIRCUMFERENCE;
      const seg = {
        ...meta,
        value,
        pct: totalRaw > 0 ? Math.round(fraction * 100) : 0,
        dashArray: `${length} ${DONUT_CIRCUMFERENCE}`,
        dashOffset: -offset,
      };
      offset += length;
      return seg;
    });
  }, [counts, totalRaw]);

  const delayBreakdown = useMemo(() => {
    const grouped = new Map<string, number>();
    for (const d of delays) {
      grouped.set(d.delay_reason, (grouped.get(d.delay_reason) ?? 0) + 1);
    }
    return Array.from(grouped.entries()).sort((a, b) => b[1] - a[1]);
  }, [delays]);

  const paymentSummary = useMemo(() => {
    let paid = 0;
    let pending = 0;
    let refund = 0;
    let paidVolume = 0;
    for (const o of orders) {
      if (o.payment_status === 'PAID') {
        paid += 1;
        paidVolume += o.total;
      } else if (o.payment_status === 'REFUND_REQUIRED') {
        refund += 1;
      } else {
        pending += 1;
      }
    }
    return { paid, pending, refund, paidVolume };
  }, [orders]);

  const invariantCards = [
    {
      label: 'Double Assigned Orders',
      value: invariants?.double_assigned_orders ?? 0,
      hint: 'Each order mapped to ≤ 1 rider',
      icon: ShieldCheck,
      warnOnly: false,
    },
    {
      label: 'Over-Capacity Riders',
      value: invariants?.over_capacity_riders ?? 0,
      hint: 'Active load never exceeds capacity',
      icon: Users,
      warnOnly: false,
    },
    {
      label: 'Load Mismatch Riders',
      value: invariants?.load_mismatch_riders ?? 0,
      hint: 'Rider load matches live order rows',
      icon: Activity,
      warnOnly: false,
    },
    {
      label: 'Stuck Ready Orders',
      value: invariants?.stuck_ready_orders ?? 0,
      hint: 'Ready orders awaiting assignment',
      icon: Clock,
      warnOnly: true,
    },
  ];

  const maxDelayCount = Math.max(1, ...delayBreakdown.map(([, c]) => c));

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
          className={`chip ${
            criticalViolations === 0 ? 'chip-success' : 'chip-error'
          }`}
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
        {invariantCards.map((card) => {
          const isClean = card.value === 0;
          const color = isClean
            ? 'var(--success)'
            : card.warnOnly
              ? 'var(--warning)'
              : 'var(--error)';
          const softBg = isClean
            ? 'var(--success-soft)'
            : card.warnOnly
              ? 'var(--warning-soft)'
              : 'var(--error-soft)';
          const Icon = isClean ? card.icon : AlertTriangle;

          return (
            <div key={card.label} className="metric-card" style={{ gap: 8 }}>
              <div className="metric-head">
                <span className="kpi-label">{card.label}</span>
                <span
                  className="metric-icon"
                  style={{ background: softBg, color }}
                >
                  <Icon size={15} />
                </span>
              </div>
              <span className="metric-value" style={{ color }}>
                {card.value}
              </span>
              <span className="metric-sub">{card.hint}</span>
            </div>
          );
        })}
      </div>

      <div className="analytics-grid-2">
        {/* Donut Chart: Order Status Share */}
        <div className="analytics-card">
          <div className="card-head">
            <div>
              <h2 className="panel-title">Order Mix</h2>
              <div className="card-subtitle">
                Live share across all lifecycle states
              </div>
            </div>
            <span className="chip chip-success tabular-nums">
              {deliveredPct}% Delivered
            </span>
          </div>

          <div className="donut-layout">
            <div className="donut-wrap">
              <svg
                width="176"
                height="176"
                viewBox="0 0 176 176"
                aria-label="Order lifecycle donut chart"
              >
                <circle
                  cx="88"
                  cy="88"
                  r={DONUT_RADIUS}
                  fill="none"
                  stroke="var(--canvas)"
                  strokeWidth="20"
                />
                <g transform="rotate(-90 88 88)">
                  {donutSegments.map((seg) =>
                    seg.value > 0 ? (
                      <circle
                        key={seg.status}
                        cx="88"
                        cy="88"
                        r={DONUT_RADIUS}
                        fill="none"
                        stroke={seg.color}
                        strokeWidth={hoveredStatus === seg.status ? 24 : 20}
                        strokeDasharray={seg.dashArray}
                        strokeDashoffset={seg.dashOffset}
                        style={{
                          transition:
                            'stroke-width 150ms ease, opacity 150ms ease',
                          opacity:
                            hoveredStatus && hoveredStatus !== seg.status
                              ? 0.35
                              : 1,
                          cursor: 'pointer',
                        }}
                        onMouseEnter={() => setHoveredStatus(seg.status)}
                        onMouseLeave={() => setHoveredStatus(null)}
                      />
                    ) : null
                  )}
                </g>
              </svg>
              <div className="donut-center">
                <span
                  className="metric-value"
                  style={{ fontSize: 28, lineHeight: 1.1 }}
                >
                  {hoveredStatus ? counts[hoveredStatus] : totalRaw}
                </span>
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    color: 'var(--text-muted)',
                    textTransform: 'uppercase',
                    letterSpacing: '0.03em',
                  }}
                >
                  {hoveredStatus ? hoveredStatus.replace('_', ' ') : 'Total Orders'}
                </span>
              </div>
            </div>

            <div className="donut-legend">
              {donutSegments.map((seg) => (
                <div
                  key={seg.status}
                  className="legend-row"
                  data-active={hoveredStatus === seg.status}
                  onMouseEnter={() => setHoveredStatus(seg.status)}
                  onMouseLeave={() => setHoveredStatus(null)}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                    <span
                      className="legend-dot"
                      style={{ background: seg.color }}
                    />
                    <span style={{ fontSize: 13, fontWeight: 500 }}>
                      {seg.label}
                    </span>
                  </span>
                  <span
                    className="tabular-nums mono"
                    style={{ fontWeight: 600, color: 'var(--text)' }}
                  >
                    {seg.value}{' '}
                    <span style={{ color: 'var(--text-muted)' }}>
                      ({seg.pct}%)
                    </span>
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Pipeline Funnel Bars + Stacked Overview */}
        <div className="analytics-card">
          <div className="card-head">
            <div>
              <h2 className="panel-title">Order Lifecycle Distribution</h2>
              <div className="card-subtitle">
                Volume flowing through each fulfillment stage
              </div>
            </div>
            <span className="chip chip-transit tabular-nums">
              {activeInFlight} Active
            </span>
          </div>

          <div
            className="stacked-bar"
            role="img"
            aria-label="Order composition stacked bar"
          >
            {donutSegments.map((seg) =>
              seg.value > 0 ? (
                <div
                  key={seg.status}
                  className="stacked-seg"
                  title={`${seg.label}: ${seg.value} (${seg.pct}%)`}
                  style={{
                    width: `${(seg.value / totalOrders) * 100}%`,
                    background: seg.color,
                  }}
                />
              ) : null
            )}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
            {STATUS_META.map((meta) => {
              const count = counts[meta.status];
              const pct = Math.round((count / totalOrders) * 100);
              return (
                <div
                  key={meta.status}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '98px 1fr 72px',
                    alignItems: 'center',
                    gap: 12,
                  }}
                >
                  <span
                    className="mono"
                    style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)' }}
                  >
                    {meta.status}
                  </span>
                  <div className="bar-track">
                    <div
                      className="bar-fill"
                      style={{ width: `${pct}%`, background: meta.color }}
                    />
                  </div>
                  <span
                    className="tabular-nums"
                    style={{ textAlign: 'right', fontWeight: 700, fontSize: 13 }}
                  >
                    {count}{' '}
                    <span style={{ color: 'var(--text-muted)', fontWeight: 500 }}>
                      ({pct}%)
                    </span>
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="analytics-grid-2">
        {/* Delay Reason Breakdown */}
        <div className="analytics-card">
          <div className="card-head">
            <div>
              <h2 className="panel-title">Delay Classifications</h2>
              <div className="card-subtitle">
                Root-cause breakdown of active late orders
              </div>
            </div>
            <span
              className={`chip ${delays.length === 0 ? 'chip-success' : 'chip-warning'}`}
            >
              {delays.length} Active
            </span>
          </div>

          {delayBreakdown.length === 0 ? (
            <div className="empty-state" style={{ padding: '18px 12px' }}>
              <CheckCircle2 size={22} color="var(--success)" />
              <div style={{ fontWeight: 600, color: 'var(--text)' }}>
                All orders on schedule
              </div>
              <div>No active delay classifications reported.</div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {delayBreakdown.map(([reason, count]) => {
                const widthPct = Math.round((count / maxDelayCount) * 100);
                return (
                  <div
                    key={reason}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'minmax(120px, 1fr) 1.2fr 42px',
                      alignItems: 'center',
                      gap: 10,
                    }}
                  >
                    <span className="chip chip-warning" style={{ justifySelf: 'start' }}>
                      {reason}
                    </span>
                    <div className="bar-track">
                      <div
                        className="bar-fill"
                        style={{
                          width: `${widthPct}%`,
                          background: 'var(--warning)',
                        }}
                      />
                    </div>
                    <span
                      className="tabular-nums mono"
                      style={{ textAlign: 'right', fontWeight: 700 }}
                    >
                      {count}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Payment Health Snapshot */}
        <div className="analytics-card">
          <div className="card-head">
            <div>
              <h2 className="panel-title">Payment Health</h2>
              <div className="card-subtitle">
                Settlement state across current order ledger
              </div>
            </div>
            <span
              className="metric-icon"
              style={{ background: 'var(--success-soft)', color: 'var(--success)' }}
            >
              <Wallet size={15} />
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <span className="metric-value">
              ₹{paymentSummary.paidVolume.toLocaleString()}
            </span>
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              verified paid volume
            </span>
          </div>

          <div className="stacked-bar" aria-label="Payment state stacked bar">
            {paymentSummary.paid > 0 && (
              <div
                className="stacked-seg"
                title={`Paid: ${paymentSummary.paid}`}
                style={{
                  width: `${(paymentSummary.paid / totalOrders) * 100}%`,
                  background: 'var(--success)',
                }}
              />
            )}
            {paymentSummary.pending > 0 && (
              <div
                className="stacked-seg"
                title={`Pending: ${paymentSummary.pending}`}
                style={{
                  width: `${(paymentSummary.pending / totalOrders) * 100}%`,
                  background: 'var(--warning)',
                }}
              />
            )}
            {paymentSummary.refund > 0 && (
              <div
                className="stacked-seg"
                title={`Refund Required: ${paymentSummary.refund}`}
                style={{
                  width: `${(paymentSummary.refund / totalOrders) * 100}%`,
                  background: 'var(--error)',
                }}
              />
            )}
          </div>

          <div className="fact-grid">
            <div className="fact-tile">
              <span className="fact-key">Paid</span>
              <span
                className="fact-val"
                style={{ color: 'var(--success)', fontSize: 15 }}
              >
                {paymentSummary.paid}
              </span>
            </div>
            <div className="fact-tile">
              <span className="fact-key">Pending</span>
              <span
                className="fact-val"
                style={{ color: 'var(--warning)', fontSize: 15 }}
              >
                {paymentSummary.pending}
              </span>
            </div>
            <div className="fact-tile">
              <span className="fact-key">Refund Req.</span>
              <span
                className="fact-val"
                style={{ color: 'var(--error)', fontSize: 15 }}
              >
                {paymentSummary.refund}
              </span>
            </div>
          </div>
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
                <td colSpan={3} style={{ padding: 0 }}>
                  <div className="empty-state">
                    <CheckCircle2 size={20} color="var(--success)" />
                    <span>No active delays detected.</span>
                  </div>
                </td>
              </tr>
            ) : (
              delays.map((d) => (
                <tr key={d.order_id}>
                  <td className="mono" style={{ fontWeight: 600 }}>
                    #{d.order_id.slice(0, 12)}
                  </td>
                  <td>
                    {KNOWN_STATUSES.has(d.status) ? (
                      <OrderStatusChip status={d.status as OrderStatus} />
                    ) : (
                      <span className="chip chip-info">{d.status}</span>
                    )}
                  </td>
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
