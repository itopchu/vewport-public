import { ListPageSkeleton } from '@/components/shared/skeletons';

export default function TeamLoading(): JSX.Element {
  return <ListPageSkeleton viewMode="details" count={6} withToolbar={false} />;
}
