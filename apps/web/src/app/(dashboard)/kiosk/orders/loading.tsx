import { ListPageSkeleton } from '@/components/shared/skeletons';

/** Route-level loading UI for `/kiosk/orders` — see
 *  `apps/web/src/components/shared/skeletons.tsx` for the convention. */
export default function KioskOrdersLoading(): JSX.Element {
  return <ListPageSkeleton viewMode="details" count={8} />;
}
