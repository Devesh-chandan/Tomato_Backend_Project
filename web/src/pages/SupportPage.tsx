import { useState } from 'react';
import { Send, ShieldAlert } from 'lucide-react';
import type { OverviewOrder, SupportAnswer } from '../types.ts';
import { api } from '../api/client.ts';

export function SupportPage({
  orders,
  adminToken,
}: {
  orders: OverviewOrder[];
  adminToken: string | null;
}) {
  const [orderId, setOrderId] = useState(orders[0]?.id ?? '');
  const [question, setQuestion] = useState('Where is my order?');
  const [result, setResult] = useState<SupportAnswer | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const selectedId = orderId || orders[0]?.id || '';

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

  return (
    <div className="page-scroll">
      <div className="page-header">
        <div>
          <h1 className="page-title">Grounded AI Support</h1>
          <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
            Answers verified against live PostgreSQL state and Redis positions; falls back to template if ungrounded
          </div>
        </div>
      </div>

      <form
        className="panel"
        style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 680 }}
        onSubmit={(e) => void ask(e)}
      >
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 12, fontWeight: 600 }}>Order</span>
          <select
            className="select"
            value={selectedId}
            onChange={(e) => setOrderId(e.target.value)}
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

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {['Where is my order?', 'Why is it late?', 'Who is my rider?'].map((q) => (
            <button
              key={q}
              type="button"
              className="btn btn-subtle btn-sm"
              onClick={() => setQuestion(q)}
            >
              {q}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <input
            className="input"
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

        {err && <div style={{ color: 'var(--error)', fontSize: 13 }}>{err}</div>}
      </form>

      {result && (
        <div
          className="panel"
          style={{ padding: 20, maxWidth: 680, display: 'flex', flexDirection: 'column', gap: 12 }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <span className="chip chip-info">{result.status}</span>
              <span className="chip chip-warning">
                <ShieldAlert size={13} />
                {result.delay_reason}
              </span>
            </div>
            <span className="mono" style={{ color: 'var(--text-muted)' }}>
              ETA: {result.eta_seconds}s
            </span>
          </div>

          <div style={{ fontSize: 15, fontWeight: 500, lineHeight: 1.55 }}>
            {result.answer}
          </div>

          <details>
            <summary style={{ cursor: 'pointer', fontSize: 12, color: 'var(--text-secondary)' }}>
              Verified database facts
            </summary>
            <pre
              className="mono"
              style={{
                background: 'var(--canvas)',
                padding: 12,
                borderRadius: 8,
                overflowX: 'auto',
                marginTop: 8,
              }}
            >
              {JSON.stringify(result.facts, null, 2)}
            </pre>
          </details>
        </div>
      )}
    </div>
  );
}
