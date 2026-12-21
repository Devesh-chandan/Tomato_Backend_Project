import { Navigation } from 'lucide-react';
import type { EvalActorsResult, OverviewRider } from '../types.ts';
import { RiderStatusChip } from '../components/StatusChip.tsx';

export function RidersPage({
  riders,
  evalActors,
  onPingRider,
}: {
  riders: OverviewRider[];
  evalActors: EvalActorsResult | null;
  onPingRider: (rider: OverviewRider) => Promise<void>;
}) {
  const onlineCount = riders.filter((r) => r.online).length;

  return (
    <div className="page-scroll">
      <div className="page-header">
        <div>
          <h1 className="page-title">Riders</h1>
          <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
            {onlineCount} of {riders.length} riders online in Redis GEO (60s freshness window)
          </div>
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
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {riders.length === 0 ? (
              <tr>
                <td colSpan={6} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 24 }}>
                  No riders seeded yet. Use <strong>Seed Fleet</strong> in Dispatch.
                </td>
              </tr>
            ) : (
              riders.map((r) => {
                const canPing = evalActors?.riders.some((e) => e.id === r.id);
                return (
                  <tr key={r.id}>
                    <td className="mono">{r.id.slice(0, 12)}</td>
                    <td>
                      <RiderStatusChip online={r.online} load={r.load} />
                    </td>
                    <td className="tabular-nums" style={{ fontWeight: 600 }}>
                      {r.load} / {r.capacity}
                    </td>
                    <td className="mono">
                      {r.lat !== null && r.lng !== null
                        ? `${r.lat.toFixed(4)}, ${r.lng.toFixed(4)}`
                        : '—'}
                    </td>
                    <td className="tabular-nums">
                      {r.speed_mps ? `${Math.round(r.speed_mps * 3.6)} km/h` : '—'}
                    </td>
                    <td>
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
