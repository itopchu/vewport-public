import { ListPageSkeleton } from '@/components/shared/skeletons';

/** Route-level loading UI for `/screens/groups` — see
 *  `apps/web/src/components/shared/skeletons.tsx` for the convention. */
export default function ScreenGroupsLoading(): JSX.Element {
  return <ListPageSkeleton viewMode="details" count={8} withToolbar={false} />;
}
