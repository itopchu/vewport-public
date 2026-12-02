'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useHydratedAuth } from '@/hooks/useHydratedAuth';
import { LoadingSpinner } from '@/components/shared/loading-spinner';

export default function RootPage(): JSX.Element {
  const router = useRouter();
  const { hydrated, isAuthenticated } = useHydratedAuth();

  useEffect(() => {
    if (!hydrated) return;
    if (isAuthenticated) {
      router.replace('/dashboard');
    } else {
      router.replace('/login');
    }
  }, [hydrated, isAuthenticated, router]);

  return (
    <div className="flex min-h-screen items-center justify-center">
      <LoadingSpinner />
    </div>
  );
}
