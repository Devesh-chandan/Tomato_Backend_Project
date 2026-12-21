import { useState } from 'react';
import { X } from 'lucide-react';
import type { OverviewRestaurant } from '../types.ts';

export function CreateOrderModal({
  restaurants,
  hasCustomerToken,
  onClose,
  onSubmit,
}: {
  restaurants: OverviewRestaurant[];
  hasCustomerToken: boolean;
  onClose: () => void;
  onSubmit: (payload: {
    restaurantId: string;
    itemName: string;
    qty: number;
    price: number;
    payImmediately: boolean;
  }) => Promise<void>;
}) {
  const [restaurantId, setRestaurantId] = useState(restaurants[0]?.id ?? '');
  const [itemName, setItemName] = useState('Margherita Pizza');
  const [qty, setQty] = useState(1);
  const [price, setPrice] = useState(320);
  const [payImmediately, setPayImmediately] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      await onSubmit({
        restaurantId,
        itemName,
        qty,
        price,
        payImmediately,
      });
      onClose();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Failed to create order');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="New Order">
      <form className="modal-card" onSubmit={(e) => void handleSubmit(e)}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 className="panel-title">New Order</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        {!hasCustomerToken && (
          <div className="chip chip-warning" style={{ borderRadius: 8, padding: 10 }}>
            Seed a demo fleet first so a Customer actor token is active.
          </div>
        )}

        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 12, fontWeight: 600 }}>Restaurant</span>
          <select
            className="select"
            value={restaurantId}
            onChange={(e) => setRestaurantId(e.target.value)}
            required
          >
            {restaurants.map((r) => (
              <option key={r.id} value={r.id}>
                Restaurant {r.id.slice(0, 8)}
              </option>
            ))}
          </select>
        </label>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 12, fontWeight: 600 }}>Item Name</span>
          <input
            className="input"
            value={itemName}
            onChange={(e) => setItemName(e.target.value)}
            required
          />
        </label>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 12, fontWeight: 600 }}>Qty</span>
            <input
              type="number"
              min={1}
              className="input"
              value={qty}
              onChange={(e) => setQty(Number(e.target.value))}
              required
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 12, fontWeight: 600 }}>Unit Price</span>
            <input
              type="number"
              min={0}
              className="input"
              value={price}
              onChange={(e) => setPrice(Number(e.target.value))}
              required
            />
          </label>
        </div>

        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
          <input
            type="checkbox"
            checked={payImmediately}
            onChange={(e) => setPayImmediately(e.target.checked)}
          />
          Send signed mock payment webhook immediately
        </label>

        {err && (
          <div style={{ color: 'var(--error)', fontSize: 13 }}>{err}</div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={busy || !hasCustomerToken || !restaurantId}
          >
            {busy ? 'Creating...' : `Place Order (${qty * price})`}
          </button>
        </div>
      </form>
    </div>
  );
}
