import { ListPageSkeleton } from '@/components/shared/skeletons';

/** Route-level loading UI for `/screens` — see
 *  `apps/web/src/components/shared/skeletons.tsx` for the convention.
 *  Screens default to the Details view (status + uptime columns are
 *  the operator's primary scan). */
export default function ScreensLoading(): JSX.Element {
  return <ListPageSkeleton viewMode="details" count={10} />;
}
