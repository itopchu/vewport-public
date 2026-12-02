import { SimplePageSkeleton } from '@/components/shared/skeletons';

/** Route-level loading UI for `/analytics/screens/[id]` — see
 *  `apps/web/src/components/shared/skeletons.tsx` for the convention. */
export default function ScreenAnalyticsDetailLoading(): JSX.Element {
  return <SimplePageSkeleton panelCount={3} withActions={false} />;
}
