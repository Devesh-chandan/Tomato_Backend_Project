import type { OrderStatus } from '../types.ts';

const ORDER_CHIP_MAP: Record<
  OrderStatus,
  { label: string; cls: string }
> = {
  PLACED: { label: 'Placed', cls: 'chip-info' },
  ACCEPTED: { label: 'Preparing', cls: 'chip-warning' },
  READY: { label: 'Ready', cls: 'chip-assigned' },
  PICKED_UP: { label: 'In transit', cls: 'chip-transit' },
  DELIVERED: { label: 'Delivered', cls: 'chip-success' },
  CANCELLED: { label: 'Cancelled', cls: 'chip-error' },
};

export function OrderStatusChip({ status }: { status: OrderStatus }) {
  const cfg = ORDER_CHIP_MAP[status];
  return (
    <span className={`chip ${cfg.cls}`}>
      <span className="chip-dot" aria-hidden="true" />
      {cfg.label}
    </span>
  );
}

export function RiderStatusChip({
  online,
  load,
}: {
  online: boolean;
  load: number;
}) {
  if (!online) {
    return (
      <span className="chip chip-idle">
        <span className="chip-dot" aria-hidden="true" />
        Offline
      </span>
    );
  }
  if (load > 0) {
    return (
      <span className="chip chip-transit">
        <span className="chip-dot" aria-hidden="true" />
        Active ({load})
      </span>
    );
  }
  return (
    <span className="chip chip-success">
      <span className="chip-dot" aria-hidden="true" />
      Available
    </span>
  );
}
