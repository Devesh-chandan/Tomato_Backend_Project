import { useState } from 'react';
import { Navigation, Radio, Search } from 'lucide-react';
import type { EvalActorsResult, OverviewRider } from '../types.ts';
import { RiderStatusChip } from '../components/StatusChip.tsx';

type RiderFilter = 'all' | 'online' | 'busy' | 'offline';

export function RidersPage({
  riders,
  evalActors,
  onPingRider,
}: {
  riders: OverviewRider[];
  evalActors: EvalActorsResult | null;
  onPingRider: (rider: OverviewRider) => Promise<void>;
}) {
  const [filter, setFilter] = useState<RiderFilter>('all');
  const [search, setSearch] = useState('');

  const onlineCount = riders.filter((r) => r.online).length;
  const busyCount = riders.filter((r) => r.online && r.load > 0).length;
  const freeSlots = riders
    .filter((r) => r.online)
    .reduce((sum, r) => sum + Math.max(0, r.capacity - r.load), 0);

  const filtered = riders.filter((r) => {
    if (search.trim() && !r.id.toLowerCase().includes(search.trim().toLowerCase())) {
      return false;
    }
    if (filter === 'online') return r.online;
    if (filter === 'busy') return r.online && r.load > 0;
    if (filter === 'offline') return !r.online;
    return true;
  });

  return (
    <div className="page-scroll">
      <div className="page-header">
        <div>
          <h1 className="page-title">Riders</h1>
          <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
            {onlineCount} of {riders.length} riders online in Redis GEO (60s freshness window)
          </div>
        </div>
        <span className="chip chip-success">
          <Radio size={13} />
          Redis GEO Live
        </span>
      </div>

      <div className="grid-cards">
        <div className="metric-card">
          <span className="kpi-label">Total Fleet</span>
          <span className="metric-value">{riders.length}</span>
        </div>
        <div className="metric-card">
          <span className="kpi-label">Online (Fresh)</span>
          <span className="metric-value" style={{ color: 'var(--success)' }}>
            {onlineCount}
          </span>
        </div>
        <div className="metric-card">
          <span className="kpi-label">Active / En Route</span>
          <span className="metric-value" style={{ color: 'var(--primary)' }}>
            {busyCount}
          </span>
        </div>
        <div className="metric-card">
          <span className="kpi-label">Available Slots</span>
          <span className="metric-value">{freeSlots}</span>
        </div>
      </div>

      <div
        className="panel"
        style={{
          padding: '12px 14px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', gap: 6 }}>
          {(['all', 'online', 'busy', 'offline'] as RiderFilter[]).map((f) => (
            <button
              key={f}
              type="button"
              className={`btn btn-sm ${filter === f ? 'btn-dark' : 'btn-subtle'}`}
              style={{ minHeight: 30, fontSize: 12 }}
              onClick={() => setFilter(f)}
            >
              {f[0]!.toUpperCase() + f.slice(1)}
            </button>
          ))}
        </div>

        <div style={{ position: 'relative', width: 240 }}>
          <Search
            size={15}
            style={{
              position: 'absolute',
              left: 12,
              top: 12,
              color: 'var(--text-muted)',
            }}
          />
          <input
            className="input input-soft"
            style={{ paddingLeft: 34, minHeight: 36 }}
            placeholder="Filter rider ID..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      <div className="data-table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Rider ID</th>
              <th>Status</th>
              <th>Capacity Load</th>
              <th>Coordinates</th>
              <th>Speed</th>
              <th style={{ textAlign: 'right' }}>Action</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td
                  colSpan={6}
                  style={{
                    textAlign: 'center',
                    color: 'var(--text-muted)',
                    padding: 28,
                  }}
                >
                  No riders match this filter. Use <strong>Seed Fleet</strong> in Dispatch.
                </td>
              </tr>
            ) : (
              filtered.map((r) => {
                const canPing = evalActors?.riders.some((e) => e.id === r.id);
                const pct = Math.min(
                  100,
                  Math.round((r.load / Math.max(1, r.capacity)) * 100)
                );
                return (
                  <tr key={r.id}>
                    <td className="mono" style={{ fontWeight: 600 }}>
                      #{r.id.slice(0, 10)}
                    </td>
                    <td>
                      <RiderStatusChip online={r.online} load={r.load} />
                    </td>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <div className="capacity-bar">
                          <div
                            className="capacity-bar-fill"
                            style={{
                              width: `${pct}%`,
                              background:
                                r.load >= r.capacity
                                  ? 'var(--error)'
                                  : r.load > 0
                                    ? 'var(--primary)'
                                    : 'var(--success)',
                            }}
                          />
                        </div>
                        <span className="tabular-nums" style={{ fontWeight: 600 }}>
                          {r.load} / {r.capacity}
                        </span>
                      </div>
                    </td>
                    <td className="mono" style={{ color: 'var(--text-secondary)' }}>
                      {r.lat !== null && r.lng !== null
                        ? `${r.lat.toFixed(4)}, ${r.lng.toFixed(4)}`
                        : '—'}
                    </td>
                    <td className="tabular-nums">
                      {r.speed_mps ? `${Math.round(r.speed_mps * 3.6)} km/h` : '—'}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <button
                        type="button"
                        className="btn btn-subtle btn-sm"
                        disabled={!canPing}
                        onClick={() => void onPingRider(r)}
                      >
                        <Navigation size={13} />
                        Ping
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
