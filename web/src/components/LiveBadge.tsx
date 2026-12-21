export type ConnectionState = 'live' | 'reconnecting' | 'offline';

export function LiveBadge({
  state,
  lastUpdated,
}: {
  state: ConnectionState;
  lastUpdated?: Date | null;
}) {
  const cfg =
    state === 'live'
      ? { cls: 'chip-success', label: 'Live' }
      : state === 'reconnecting'
        ? { cls: 'chip-warning', label: 'Reconnecting' }
        : { cls: 'chip-error', label: 'Offline' };

  return (
    <div
      className="toolbar-pill"
      style={{ padding: '4px 12px', gap: 8 }}
      role="status"
      aria-live="polite"
    >
      <span className={`chip ${cfg.cls}`}>
        <span className="chip-dot" aria-hidden="true" />
        {cfg.label}
      </span>
      {lastUpdated && (
        <span className="mono" style={{ color: 'var(--text-muted)' }}>
          {lastUpdated.toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          })}
        </span>
      )}
    </div>
  );
}
