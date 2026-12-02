import { ListPageSkeleton } from '@/components/shared/skeletons';

export default function SchedulesLoading(): JSX.Element {
  return <ListPageSkeleton viewMode="details" count={10} />;
}
