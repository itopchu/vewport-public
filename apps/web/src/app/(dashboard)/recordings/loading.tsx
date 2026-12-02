import { ListPageSkeleton } from '@/components/shared/skeletons';

export default function RecordingsLoading(): JSX.Element {
  return <ListPageSkeleton viewMode="details" count={10} />;
}
