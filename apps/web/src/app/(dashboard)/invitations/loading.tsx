import { ListPageSkeleton } from '@/components/shared/skeletons';

/** Route-level loading UI for `/invitations` — see
 *  `apps/web/src/components/shared/skeletons.tsx` for the convention. */
export default function InvitationsLoading(): JSX.Element {
  return <ListPageSkeleton viewMode="details" count={6} withActions={false} />;
}
