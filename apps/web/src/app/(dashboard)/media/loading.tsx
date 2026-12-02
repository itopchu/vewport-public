import { ListPageSkeleton } from '@/components/shared/skeletons';

/** Media defaults to Icons with square preview tiles (asset
 *  thumbnails read better as 1:1 than 16:9). */
export default function MediaLoading(): JSX.Element {
  return <ListPageSkeleton viewMode="icons" count={12} aspect="1/1" />;
}
