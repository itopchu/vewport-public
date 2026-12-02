'use client';

import { useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeSync } from '@/components/shared/ThemeSync';
import { ToasterThemed } from '@/components/shared/ToasterThemed';
import { AnalyticsProvider } from '@/components/analytics/AnalyticsProvider';

export function Providers({ children }: { children: ReactNode }): JSX.Element {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            refetchOnWindowFocus: false,
            retry: 1,
            staleTime: 30_000,
          },
          mutations: {
            retry: 0,
          },
        },
      }),
  );

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeSync />
      <ToasterThemed />
      <AnalyticsProvider />
      {children}
    </QueryClientProvider>
  );
}
