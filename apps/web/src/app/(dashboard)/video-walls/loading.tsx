import { ListPageSkeleton } from '@/components/shared/skeletons';

/** Route-level skeleton for the VideoWalls list page — header + toolbar +
 *  card grid, matching the page's own loading branch so the two states
 *  are visually identical and the layout doesn't reflow. */
export default function VideoWallsLoading(): JSX.Element {
  return (
    <ListPageSkeleton
      viewMode="icons"
      count={8}
      aspect="16/9"
      withToolbar={true}
    />
  );
}
