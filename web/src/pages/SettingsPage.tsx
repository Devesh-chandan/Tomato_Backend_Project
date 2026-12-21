import { ExternalLink } from 'lucide-react';
import type { EvalActorsResult } from '../types.ts';

export function SettingsPage({
  health,
  evalActors,
  onSeedFleet,
}: {
  health: { status: string; postgres: string; redis: string } | null;
  evalActors: EvalActorsResult | null;
  onSeedFleet: () => Promise<void>;
}) {
  return (
    <div className="page-scroll">
      <div className="page-header">
        <div>
          <h1 className="page-title">Settings & System</h1>
          <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
            Infrastructure health, API documentation, and eval actor session state
          </div>
        </div>
        <a
          href="/docs"
          target="_blank"
          rel="noreferrer"
          className="btn btn-dark"
          style={{ textDecoration: 'none' }}
        >
          OpenAPI Docs (/docs)
          <ExternalLink size={15} />
        </a>
      </div>

      <div className="grid-cards" style={{ maxWidth: 720 }}>
        <div className="metric-card">
          <span className="kpi-label">API Status</span>
          <span className="metric-value" style={{ color: 'var(--success)' }}>
            {health?.status ?? 'Checking...'}
          </span>
        </div>
        <div className="metric-card">
          <span className="kpi-label">PostgreSQL</span>
          <span className="metric-value">{health?.postgres ?? '—'}</span>
        </div>
        <div className="metric-card">
          <span className="kpi-label">Redis GEO / PubSub</span>
          <span className="metric-value">{health?.redis ?? '—'}</span>
        </div>
      </div>

      <div className="panel" style={{ padding: 20, maxWidth: 720, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <h2 className="panel-title">Eval Actors Session</h2>
        <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
          Seeded actors are stored in memory for interactive testing from the Dispatch Command Center.
        </div>
        <div style={{ display: 'flex', gap: 16, fontSize: 13 }}>
          <span>Riders: <strong>{evalActors?.riders.length ?? 0}</strong></span>
          <span>Restaurants: <strong>{evalActors?.restaurants.length ?? 0}</strong></span>
          <span>Customers: <strong>{evalActors?.customers.length ?? 0}</strong></span>
        </div>
        <div>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void onSeedFleet()}
          >
            Seed Demo Fleet (6 Riders, 2 Restaurants, 2 Customers)
          </button>
        </div>
      </div>
    </div>
  );
}
