import Link from 'next/link';
import type { ReactNode } from 'react';
import { VewportMark } from '@/components/brand/vewport-mark';
import { cn } from '@/lib/utils';

interface AuthCardProps {
  title: string;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
}

export function AuthCard({ title, description, children, footer, className }: AuthCardProps): JSX.Element {
  return (
    <div className={cn('w-full max-w-md', className)}>
      <div className="mb-6 text-center">
        <Link
          href="/"
          // Standalone brand/home link, so the 44px floor applies below `lg`
          // (MOBILE.md §3). It measured 121x32.
          className="inline-flex items-center gap-2 font-display text-xl font-bold text-text-primary max-lg:min-h-11"
        >
          <VewportMark className="h-8 w-8 shadow-glow-primary" />
          Vewport
        </Link>
      </div>
      <div className="rounded-lg border border-border bg-bg-secondary p-8">
        <div className="mb-6 space-y-1">
          <h1 className="font-display text-2xl font-bold text-text-primary">{title}</h1>
          {description && <p className="text-sm text-text-secondary">{description}</p>}
        </div>
        {children}
      </div>
      {footer && <div className="mt-6 text-center text-sm text-text-secondary">{footer}</div>}
    </div>
  );
}
