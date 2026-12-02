import { ListPageSkeleton } from '@/components/shared/skeletons';

export default function CompositionsLoading(): JSX.Element {
  return <ListPageSkeleton viewMode="icons" count={8} aspect="16/9" />;
}
