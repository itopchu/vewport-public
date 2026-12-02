import { AlertCircle, CheckCircle2, Info, XCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export type AlertVariant = 'info' | 'success' | 'warning' | 'error';

interface AlertProps {
  variant?: AlertVariant;
  title?: string;
  children?: ReactNode;
  className?: string;
}

const VARIANT_STYLES: Record<AlertVariant, string> = {
  info: 'border-[color:var(--info-500)]/40 bg-[color:var(--info-500)]/10 text-[color:var(--info-500)]',
  success: 'border-status-success/40 bg-status-success/10 text-status-success',
  warning: 'border-status-warning/40 bg-status-warning/10 text-status-warning',
  error: 'border-status-error/40 bg-status-error/10 text-status-error',
};

const VARIANT_ICONS: Record<AlertVariant, typeof AlertCircle> = {
  info: Info,
  success: CheckCircle2,
  warning: AlertCircle,
  error: XCircle,
};

export function Alert({ variant = 'info', title, children, className }: AlertProps): JSX.Element {
  const Icon = VARIANT_ICONS[variant];
  return (
    <div
      role="alert"
      className={cn(
        'flex items-start gap-3 rounded-md border px-4 py-3 text-sm',
        VARIANT_STYLES[variant],
        className,
      )}
    >
      <Icon className="h-[1.125rem] w-[1.125rem] mt-0.5 shrink-0" />
      <div className="min-w-0 flex-1">
        {title && <p className="font-medium">{title}</p>}
        {children && <div className={cn(title && 'mt-1', 'text-sm opacity-90')}>{children}</div>}
      </div>
    </div>
  );
}
