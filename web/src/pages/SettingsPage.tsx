import { useState } from 'react';
import {
  ExternalLink,
  Server,
  Database,
  Radio,
  Users,
  Store,
  UserCheck,
  ShieldCheck,
  AlertTriangle,
  Sparkles,
  Link2,
} from 'lucide-react';
import type { EvalActorsResult } from '../types.ts';

function isOk(status: string | undefined): boolean {
  if (!status) return false;
  const s = status.toLowerCase();
  return s === 'ok' || s === 'healthy' || s === 'up';
}

export function SettingsPage({
  health,
  evalActors,
  onSeedFleet,
}: {
  health: { status: string; postgres: string; redis: string } | null;
  evalActors: EvalActorsResult | null;
  onSeedFleet: () => Promise<void>;
}) {
  const [seeding, setSeeding] = useState(false);
  const [seedErr, setSeedErr] = useState<string | null>(null);

  const allHealthy =
    isOk(health?.status) && isOk(health?.postgres) && isOk(health?.redis);

  const ridersCount = evalActors?.riders.length ?? 0;
  const restaurantsCount = evalActors?.restaurants.length ?? 0;
  const customersCount = evalActors?.customers.length ?? 0;
  const totalActors = ridersCount + restaurantsCount + customersCount;

  const handleSeed = async () => {
    setSeeding(true);
    setSeedErr(null);
    try {
      await onSeedFleet();
    } catch (err) {
      setSeedErr(err instanceof Error ? err.message : 'Failed to seed demo fleet');
    } finally {
      setSeeding(false);
    }
  };

  const healthCards = [
    {
      label: 'API Status',
      value: health?.status ?? 'Checking...',
      hint: 'Fastify REST gateway & SSE streaming',
      ok: isOk(health?.status),
      pending: !health,
      icon: Server,
    },
    {
      label: 'PostgreSQL',
      value: health?.postgres ?? 'Checking...',
      hint: 'Primary ACID ledger & invariant state',
      ok: isOk(health?.postgres),
      pending: !health,
      icon: Database,
    },
    {
      label: 'Redis GEO / PubSub',
      value: health?.redis ?? 'Checking...',
      hint: 'Live rider coordinates & dispatch events',
      ok: isOk(health?.redis),
      pending: !health,
      icon: Radio,
    },
  ];

  const endpoints = [
    { label: 'OpenAPI / Swagger UI', path: '/docs', link: true },
    { label: 'Health Endpoint', path: '/health', link: true },
    { label: 'Admin Overview Snapshot', path: '/api/admin/overview', link: false },
    { label: 'Eval Actor Seeder', path: '/api/eval/actors', link: false },
  ];

  return (
    <div className="page-scroll">
      <div className="page-header">
        <div>
          <h1 className="page-title">Settings & System</h1>
          <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
            Infrastructure health, API documentation, and eval actor session state
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span
            className={`chip ${
              !health
                ? 'chip-warning'
                : allHealthy
                  ? 'chip-success'
                  : 'chip-error'
            }`}
          >
            {allHealthy ? (
              <>
                <ShieldCheck size={14} />
                All Systems Operational
              </>
            ) : (
              <>
                <AlertTriangle size={14} />
                {!health ? 'Checking Health...' : 'Degraded Service'}
              </>
            )}
          </span>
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
      </div>

      <div className="grid-cards">
        {healthCards.map((card) => {
          const color = card.pending
            ? 'var(--warning)'
            : card.ok
              ? 'var(--success)'
              : 'var(--error)';
          const softBg = card.pending
            ? 'var(--warning-soft)'
            : card.ok
              ? 'var(--success-soft)'
              : 'var(--error-soft)';
          const Icon = card.icon;

          return (
            <div key={card.label} className="metric-card" style={{ gap: 8 }}>
              <div className="metric-head">
                <span className="kpi-label">{card.label}</span>
                <span className="metric-icon" style={{ background: softBg, color }}>
                  <Icon size={15} />
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span
                  style={{
                    width: 9,
                    height: 9,
                    borderRadius: 999,
                    background: color,
                    flexShrink: 0,
                  }}
                />
                <span
                  className="metric-value"
                  style={{ color, textTransform: 'uppercase', fontSize: 20 }}
                >
                  {card.value}
                </span>
              </div>
              <span className="metric-sub">{card.hint}</span>
            </div>
          );
        })}
      </div>

      <div className="analytics-grid-2">
        <div className="analytics-card">
          <div className="card-head">
            <div>
              <h2 className="panel-title">Eval Actors Session</h2>
              <div className="card-subtitle">
                Seeded actors are stored in memory for interactive testing from the Dispatch Command Center
              </div>
            </div>
            <span className={`chip ${totalActors > 0 ? 'chip-success' : 'chip-idle'}`}>
              {totalActors > 0 ? `${totalActors} Active` : 'Not Seeded'}
            </span>
          </div>

          <div className="fact-grid">
            <div className="fact-tile" style={{ gap: 4 }}>
              <span
                className="fact-key"
                style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
              >
                <Users size={12} />
                Riders
              </span>
              <span className="metric-value" style={{ fontSize: 22 }}>
                {ridersCount}
              </span>
            </div>
            <div className="fact-tile" style={{ gap: 4 }}>
              <span
                className="fact-key"
                style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
              >
                <Store size={12} />
                Restaurants
              </span>
              <span className="metric-value" style={{ fontSize: 22 }}>
                {restaurantsCount}
              </span>
            </div>
            <div className="fact-tile" style={{ gap: 4 }}>
              <span
                className="fact-key"
                style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
              >
                <UserCheck size={12} />
                Customers
              </span>
              <span className="metric-value" style={{ fontSize: 22 }}>
                {customersCount}
              </span>
            </div>
          </div>

          {seedErr && (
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
                fontSize: 13,
              }}
            >
              <AlertTriangle size={15} />
              {seedErr}
            </div>
          )}

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-primary"
              disabled={seeding}
              onClick={() => void handleSeed()}
            >
              <Sparkles size={15} />
              {seeding
                ? 'Seeding Fleet...'
                : 'Seed Demo Fleet (6 Riders, 2 Restaurants, 2 Customers)'}
            </button>
          </div>
        </div>

        <div className="analytics-card">
          <div className="card-head">
            <div>
              <h2 className="panel-title">System Endpoints</h2>
              <div className="card-subtitle">
                Quick links for inspecting live backend contracts and telemetry
              </div>
            </div>
            <span
              className="metric-icon"
              style={{ background: 'var(--info-soft)', color: 'var(--info)' }}
            >
              <Link2 size={15} />
            </span>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {endpoints.map((ep) => (
              <div key={ep.path} className="legend-row">
                <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                  <span style={{ fontSize: 13, fontWeight: 600 }}>{ep.label}</span>
                  <span className="mono" style={{ color: 'var(--text-muted)' }}>
                    {ep.path}
                  </span>
                </div>
                {ep.link ? (
                  <a
                    href={ep.path}
                    target="_blank"
                    rel="noreferrer"
                    className="btn btn-subtle btn-sm"
                    style={{ textDecoration: 'none', minHeight: 28, fontSize: 12 }}
                  >
                    Open
                    <ExternalLink size={12} />
                  </a>
                ) : (
                  <span className="chip chip-idle mono">GET / POST</span>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
