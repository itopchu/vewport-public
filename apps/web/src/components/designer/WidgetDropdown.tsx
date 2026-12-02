'use client';

import { useEffect, useRef } from 'react';
import {
  Clock,
  Cloud,
  Rss,
  MessageSquare,
  Table,
  Code,
  QrCode,
  Timer,
  CalendarDays,
  Banknote,
  BarChart3,
} from 'lucide-react';

interface WidgetOption {
  id: string;
  label: string;
  icon: React.ReactNode;
  available: boolean;
}

const OPTIONS: WidgetOption[] = [
  { id: 'clock', label: 'Clock', icon: <Clock className="h-4 w-4" />, available: true },
  { id: 'weather', label: 'Weather', icon: <Cloud className="h-4 w-4" />, available: true },
  { id: 'rss', label: 'RSS', icon: <Rss className="h-4 w-4" />, available: true },
  { id: 'qr', label: 'QR Code', icon: <QrCode className="h-4 w-4" />, available: true },
  { id: 'html', label: 'HTML', icon: <Code className="h-4 w-4" />, available: true },
  { id: 'countdown', label: 'Countdown', icon: <Timer className="h-4 w-4" />, available: true },
  { id: 'social', label: 'Social', icon: <MessageSquare className="h-4 w-4" />, available: true },
  { id: 'table', label: 'Table', icon: <Table className="h-4 w-4" />, available: true },
  { id: 'calendar', label: 'Calendar', icon: <CalendarDays className="h-4 w-4" />, available: true },
  { id: 'fx', label: 'FX rate', icon: <Banknote className="h-4 w-4" />, available: true },
  { id: 'chart', label: 'Chart', icon: <BarChart3 className="h-4 w-4" />, available: true },
];

interface WidgetDropdownProps {
  onClose: () => void;
}

export function WidgetDropdown({ onClose }: WidgetDropdownProps): JSX.Element {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handler = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onClose();
      }
    };
    window.addEventListener('mousedown', handler);
    return () => window.removeEventListener('mousedown', handler);
  }, [onClose]);

  return (
    <div
      ref={ref}
      className="absolute left-0 top-full z-30 mt-1 w-56 rounded-md border border-border bg-bg-elevated p-2 shadow-xl"
    >
      <div className="mb-2 px-1 text-xs font-medium uppercase tracking-wide text-text-tertiary">
        Widgets
      </div>
      <div className="grid grid-cols-1 gap-0.5">
        {OPTIONS.map((opt) => (
          <div
            key={opt.id}
            title="Drag from the Widgets section on the left"
            className={
              opt.available
                ? 'flex items-center gap-2 rounded px-2 py-1.5 text-left text-sm text-text-secondary'
                : 'flex items-center gap-2 rounded px-2 py-1.5 text-left text-sm text-text-tertiary opacity-60'
            }
          >
            {opt.icon}
            <span>{opt.label}</span>
          </div>
        ))}
      </div>
      <div className="mt-2 border-t border-border pt-2 px-1 text-xs text-text-tertiary">
        Drag from the left panel to place a widget.
      </div>
    </div>
  );
}
