import {
  Map,
  Package,
  Bike,
  CreditCard,
  MessageSquareText,
  BarChart3,
  Settings,
} from 'lucide-react';
import type { NavPage } from '../types.ts';

const NAV_ITEMS: Array<{
  id: NavPage;
  label: string;
  icon: typeof Map;
}> = [
  { id: 'dispatch', label: 'Dispatch', icon: Map },
  { id: 'orders', label: 'Orders', icon: Package },
  { id: 'riders', label: 'Riders', icon: Bike },
  { id: 'payments', label: 'Payments', icon: CreditCard },
  { id: 'support', label: 'Support', icon: MessageSquareText },
  { id: 'analytics', label: 'Analytics', icon: BarChart3 },
];

export function NavigationRail({
  active,
  onSelect,
}: {
  active: NavPage;
  onSelect: (page: NavPage) => void;
}) {
  return (
    <nav className="nav-rail" aria-label="Primary navigation">
      <div className="brand-mark" title="Tomato Live">
        T
      </div>
      <div className="nav-items">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isCurrent = active === item.id;
          return (
            <button
              key={item.id}
              type="button"
              className="nav-btn"
              aria-label={item.label}
              title={item.label}
              aria-current={isCurrent ? 'page' : undefined}
              onClick={() => onSelect(item.id)}
            >
              <Icon size={20} strokeWidth={1.9} />
            </button>
          );
        })}
      </div>
      <button
        type="button"
        className="nav-btn"
        aria-label="Settings"
        title="Settings"
        aria-current={active === 'settings' ? 'page' : undefined}
        onClick={() => onSelect('settings')}
      >
        <Settings size={20} strokeWidth={1.9} />
      </button>
    </nav>
  );
}
