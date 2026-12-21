import { Check } from 'lucide-react';
import type { OrderStatus } from '../types.ts';

const STEPS: Array<{ status: OrderStatus; label: string }> = [
  { status: 'PLACED', label: 'Order Placed' },
  { status: 'ACCEPTED', label: 'Restaurant Accepted' },
  { status: 'READY', label: 'Ready for Pickup' },
  { status: 'PICKED_UP', label: 'Picked Up' },
  { status: 'DELIVERED', label: 'Delivered' },
];

export function StopTimeline({ status }: { status: OrderStatus }) {
  if (status === 'CANCELLED') {
    return (
      <div className="timeline">
        <div className="timeline-step">
          <div
            className="timeline-node"
            style={{ background: 'var(--error-soft)', color: 'var(--error)' }}
          >
            !
          </div>
          <div>
            <div style={{ fontWeight: 600, color: 'var(--error)' }}>
              Order Cancelled
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              Slot released and refund flagged if paid
            </div>
          </div>
        </div>
      </div>
    );
  }

  const currentIndex = STEPS.findIndex((s) => s.status === status);

  return (
    <div className="timeline" aria-label="Order progress timeline">
      {STEPS.map((step, idx) => {
        const done = idx < currentIndex || status === 'DELIVERED';
        const active = idx === currentIndex && status !== 'DELIVERED';

        return (
          <div key={step.status} className="timeline-step">
            <div
              className={`timeline-node ${
                done
                  ? 'timeline-node-done'
                  : active
                    ? 'timeline-node-active'
                    : 'timeline-node-pending'
              }`}
            >
              {done ? <Check size={12} strokeWidth={2.5} /> : idx + 1}
            </div>
            <div style={{ flex: 1 }}>
              <div
                style={{
                  fontWeight: active ? 600 : 500,
                  color: done || active ? 'var(--text)' : 'var(--text-muted)',
                  fontSize: 13,
                }}
              >
                {step.label}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
