'use client';

import { useEffect, useRef } from 'react';
import { Square, Circle, Triangle, Minus, MoveUpRight, Star } from 'lucide-react';
import type { ShapeKind } from '@vewport/shared-types';
import { ElementType } from '@vewport/shared-types';
import { useDesignEngine } from './DesignerEngineContext';
import { useDesignerStore } from '@/stores/designerStore';
import { cn } from '@/lib/utils';

interface ShapeOption {
  kind: ShapeKind | 'arrow' | 'star';
  label: string;
  icon: React.ReactNode;
  disabled?: boolean;
}

const OPTIONS: ShapeOption[] = [
  { kind: 'rectangle', label: 'Rectangle', icon: <Square className="h-[1.125rem] w-[1.125rem]" /> },
  { kind: 'ellipse', label: 'Ellipse', icon: <Circle className="h-[1.125rem] w-[1.125rem]" /> },
  { kind: 'triangle', label: 'Triangle', icon: <Triangle className="h-[1.125rem] w-[1.125rem]" /> },
  { kind: 'line', label: 'Line', icon: <Minus className="h-[1.125rem] w-[1.125rem]" /> },
  { kind: 'arrow', label: 'Arrow (coming soon)', icon: <MoveUpRight className="h-[1.125rem] w-[1.125rem]" />, disabled: true },
  { kind: 'star', label: 'Star (coming soon)', icon: <Star className="h-[1.125rem] w-[1.125rem]" />, disabled: true },
];

interface ShapeDropdownProps {
  onClose: () => void;
}

export function ShapeDropdown({ onClose }: ShapeDropdownProps): JSX.Element {
  const engine = useDesignEngine();
  const setActiveShapeKind = useDesignerStore((s) => s.setActiveShapeKind);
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

  const handleSelect = (opt: ShapeOption): void => {
    if (opt.disabled) return;
    const kind = opt.kind as ShapeKind;
    setActiveShapeKind(kind);
    if (engine) {
      engine.addElement(ElementType.SHAPE, { type: ElementType.SHAPE, shape: kind });
    }
    onClose();
  };

  return (
    <div
      ref={ref}
      className="absolute left-0 top-full z-30 mt-1 grid w-48 grid-cols-3 gap-1 rounded-md border border-border bg-bg-elevated p-2 shadow-xl"
    >
      {OPTIONS.map((opt) => (
        <button
          key={opt.kind}
          type="button"
          disabled={opt.disabled}
          onClick={() => handleSelect(opt)}
          title={opt.label}
          className={cn(
            'flex h-12 flex-col items-center justify-center gap-0.5 rounded border border-transparent text-xs text-text-secondary',
            'hover:border-border hover:bg-bg-tertiary hover:text-text-primary',
            'disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-transparent disabled:hover:bg-transparent',
          )}
        >
          {opt.icon}
        </button>
      ))}
    </div>
  );
}
