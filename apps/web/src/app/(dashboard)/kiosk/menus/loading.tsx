import { ListPageSkeleton } from '@/components/shared/skeletons';

/** Route-level loading UI for `/kiosk/menus` — see
 *  `apps/web/src/components/shared/skeletons.tsx` for the convention. */
export default function KioskMenusLoading(): JSX.Element {
  return <ListPageSkeleton viewMode="icons" count={6} />;
}
