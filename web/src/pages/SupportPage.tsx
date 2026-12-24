import { useState } from 'react';
import {
  Send,
  ShieldCheck,
  ShieldAlert,
  Sparkles,
  Clock,
  MapPin,
  Database,
  Code2,
  AlertCircle,
} from 'lucide-react';
import type { OrderStatus, OverviewOrder, SupportAnswer } from '../types.ts';
import { api } from '../api/client.ts';
import { OrderStatusChip } from '../components/StatusChip.tsx';
import { StopTimeline } from '../components/StopTimeline.tsx';

const QUICK_PROMPTS = [
  'Where is my order?',
  'Why is it late?',
  'Who is my rider?',
  'What is my ETA?',
] as const;

const KNOWN_STATUSES: ReadonlySet<string> = new Set([
  'PLACED',
  'ACCEPTED',
  'READY',
  'PICKED_UP',
  'DELIVERED',
  'CANCELLED',
]);

function formatEta(seconds: number): string {
  if (seconds <= 0) return 'Arrived / Complete';
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  if (mins === 0) return `${secs}s`;
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

function formatFactValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number' || typeof value === 'string') return String(value);
  return JSON.stringify(value);
}

export function SupportPage({
  orders,
  adminToken,
}: {
  orders: OverviewOrder[];
  adminToken: string | null;
}) {
  const [orderId, setOrderId] = useState(orders[0]?.id ?? '');
  const [question, setQuestion] = useState<string>(QUICK_PROMPTS[0]);
  const [result, setResult] = useState<SupportAnswer | null>(null);
  const [showRawJson, setShowRawJson] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const selectedId = orderId || orders[0]?.id || '';
  const selectedOrder = orders.find((o) => o.id === selectedId) ?? null;

  const ask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken || !selectedId) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await api.askSupport(adminToken, selectedId, question);
      setResult(res);
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Support request failed');
    } finally {
      setBusy(false);
    }
  };

  const resultIsCleanDelay =
    result &&
    (result.delay_reason === 'NONE' ||
      result.delay_reason === 'ON_TIME' ||
      result.delay_reason === 'NO_DELAY');

  return (
    <div className="page-scroll">
      <div className="page-header">
        <div>
          <h1 className="page-title">Grounded AI Support</h1>
          <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
            Answers verified against live PostgreSQL state and Redis positions;
            falls back to template if ungrounded
          </div>
        </div>
        <span className={`chip ${adminToken ? 'chip-success' : 'chip-warning'}`}>
          {adminToken ? (
            <>
              <ShieldCheck size={14} />
              Live DB + Redis Verified
            </>
          ) : (
            <>
              <AlertCircle size={14} />
              Auth Token Missing
            </>
          )}
        </span>
      </div>

      {selectedOrder && (
        <div className="grid-cards">
          <div className="metric-card">
            <span className="kpi-label">Selected Order</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 2 }}>
              <span className="metric-value mono" style={{ fontSize: 18 }}>
                #{selectedOrder.id.slice(0, 8)}
              </span>
              <OrderStatusChip status={selectedOrder.status} />
            </div>
          </div>

          <div className="metric-card">
            <span className="kpi-label">Payment Status</span>
            <div style={{ marginTop: 4 }}>
              <span
                className={`chip ${
                  selectedOrder.payment_status === 'PAID'
                    ? 'chip-success'
                    : selectedOrder.payment_status === 'REFUND_REQUIRED'
                      ? 'chip-error'
                      : 'chip-warning'
                }`}
              >
                <span className="chip-dot" />
                {selectedOrder.payment_status}
              </span>
            </div>
          </div>

          <div className="metric-card">
            <span className="kpi-label">Assigned Rider</span>
            <span className="metric-value mono" style={{ fontSize: 18, marginTop: 2 }}>
              {selectedOrder.rider_id
                ? `#${selectedOrder.rider_id.slice(0, 8)}`
                : 'Unassigned'}
            </span>
          </div>

          <div className="metric-card">
            <span className="kpi-label">Order Total</span>
            <span className="metric-value">
              ₹{selectedOrder.total.toLocaleString()}
            </span>
          </div>
        </div>
      )}

      <div className="support-layout">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <form
            className="analytics-card"
            onSubmit={(e) => void ask(e)}
          >
            <div className="card-head">
              <div>
                <h2 className="panel-title">Ask Support Assistant</h2>
                <div className="card-subtitle">
                  Pick an order and ask a natural-language status question
                </div>
              </div>
              <span className="chip chip-idle">
                <Sparkles size={12} />
                Grounded
              </span>
            </div>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span className="kpi-label">Order</span>
              <select
                className="select input-soft"
                value={selectedId}
                onChange={(e) => {
                  setOrderId(e.target.value);
                  setResult(null);
                  setErr(null);
                }}
                required
              >
                {orders.length === 0 ? (
                  <option value="">No orders available</option>
                ) : (
                  orders.map((o) => (
                    <option key={o.id} value={o.id}>
                      #{o.id.slice(0, 8)} — {o.status} (₹{o.total})
                    </option>
                  ))
                )}
              </select>
            </label>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span className="kpi-label">Quick Prompts</span>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {QUICK_PROMPTS.map((q) => {
                  const active = question === q;
                  return (
                    <button
                      key={q}
                      type="button"
                      className={`btn btn-sm ${active ? 'btn-dark' : 'btn-subtle'}`}
                      onClick={() => setQuestion(q)}
                    >
                      {q}
                    </button>
                  );
                })}
              </div>
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input
                className="input"
                style={{ flex: 1, minWidth: 220 }}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="Ask about an order..."
                required
              />
              <button
                type="submit"
                className="btn btn-primary"
                disabled={busy || !selectedId || !adminToken}
              >
                <Send size={15} />
                {busy ? 'Checking...' : 'Ask'}
              </button>
            </div>

            {err && (
              <div
                role="alert"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '10px 12px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--error-soft)',
                  color: 'var(--error)',
                  border: '1px solid rgb(198 47 53 / 22%)',
                  fontSize: 13,
                  fontWeight: 500,
                }}
              >
                <AlertCircle size={15} />
                {err}
              </div>
            )}
          </form>

          {result ? (
            <div className="analytics-card">
              <div className="card-head" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  {KNOWN_STATUSES.has(result.status) ? (
                    <OrderStatusChip status={result.status as OrderStatus} />
                  ) : (
                    <span className="chip chip-info">{result.status}</span>
                  )}
                  <span
                    className={`chip ${
                      resultIsCleanDelay ? 'chip-success' : 'chip-warning'
                    }`}
                  >
                    {resultIsCleanDelay ? (
                      <ShieldCheck size={13} />
                    ) : (
                      <ShieldAlert size={13} />
                    )}
                    {result.delay_reason}
                  </span>
                </div>
                <span className="chip chip-idle mono">
                  <Clock size={12} />
                  ETA: {formatEta(result.eta_seconds)}
                </span>
              </div>

              <div className="answer-callout">{result.answer}</div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: 12,
                      fontWeight: 600,
                      color: 'var(--text-secondary)',
                    }}
                  >
                    <Database size={13} />
                    Verified Database Facts
                  </span>
                  <button
                    type="button"
                    className="btn btn-subtle btn-sm"
                    style={{ minHeight: 28, fontSize: 12 }}
                    onClick={() => setShowRawJson((prev) => !prev)}
                  >
                    <Code2 size={13} />
                    {showRawJson ? 'Show Cards' : 'Raw JSON'}
                  </button>
                </div>

                {showRawJson ? (
                  <pre
                    className="mono"
                    style={{
                      background: 'var(--canvas)',
                      border: '1px solid var(--border)',
                      padding: 12,
                      borderRadius: 'var(--radius-sm)',
                      overflowX: 'auto',
                      margin: 0,
                    }}
                  >
                    {JSON.stringify(result.facts, null, 2)}
                  </pre>
                ) : (
                  <div className="fact-grid">
                    {Object.entries(result.facts).map(([k, v]) => (
                      <div key={k} className="fact-tile">
                        <span className="fact-key">{k.replaceAll('_', ' ')}</span>
                        <span className="fact-val">{formatFactValue(v)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="analytics-card">
              <div className="empty-state">
                <Sparkles size={22} style={{ color: 'var(--primary)', opacity: 0.7 }} />
                <div style={{ fontWeight: 600, color: 'var(--text)' }}>
                  No verified answer yet
                </div>
                <div>
                  Choose a quick prompt above and click <strong>Ask</strong> to
                  query live PostgreSQL state and Redis rider telemetry.
                </div>
              </div>
            </div>
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="analytics-card">
            <div className="card-head">
              <div>
                <h2 className="panel-title">Order Snapshot</h2>
                <div className="card-subtitle">
                  Live fulfillment context used for grounding
                </div>
              </div>
            </div>

            {selectedOrder ? (
              <>
                <StopTimeline status={selectedOrder.status} />

                <div
                  style={{
                    borderTop: '1px solid var(--border)',
                    paddingTop: 12,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    fontSize: 12,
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
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        color: 'var(--text-secondary)',
                      }}
                    >
                      <MapPin size={13} />
                      Pickup
                    </span>
                    <span className="mono">
                      {selectedOrder.rest_lat.toFixed(4)},{' '}
                      {selectedOrder.rest_lng.toFixed(4)}
                    </span>
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        color: 'var(--text-secondary)',
                      }}
                    >
                      <MapPin size={13} color="var(--primary)" />
                      Dropoff
                    </span>
                    <span className="mono">
                      {selectedOrder.drop_lat !== null &&
                      selectedOrder.drop_lng !== null
                        ? `${selectedOrder.drop_lat.toFixed(4)}, ${selectedOrder.drop_lng.toFixed(4)}`
                        : '—'}
                    </span>
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        color: 'var(--text-secondary)',
                      }}
                    >
                      <Clock size={13} />
                      Created
                    </span>
                    <span className="mono">
                      {new Date(selectedOrder.created_at).toLocaleTimeString()}
                    </span>
                  </div>
                </div>
              </>
            ) : (
              <div className="empty-state">
                No orders loaded. Create or simulate an order to inspect live support answers.
              </div>
            )}
          </div>

          <div
            className="analytics-card"
            style={{ background: 'var(--primary-subtle)', borderColor: 'rgb(240 68 22 / 18%)' }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <ShieldCheck size={16} color="var(--primary)" />
              <span style={{ fontWeight: 700, fontSize: 13 }}>
                How Grounding Works
              </span>
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.55 }}>
              Every answer is cross-checked against PostgreSQL order state and
              Redis rider positions outside any open DB transaction. If the
              model output cannot be verified against facts, Tomato returns a
              deterministic safe template instead.
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
