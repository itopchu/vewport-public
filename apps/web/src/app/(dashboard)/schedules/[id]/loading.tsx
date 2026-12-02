import { SimplePageSkeleton } from '@/components/shared/skeletons';

/** Route-level loading UI for `/schedules/[id]` — see
 *  `apps/web/src/components/shared/skeletons.tsx` for the convention. */
export default function ScheduleDetailLoading(): JSX.Element {
  return <SimplePageSkeleton panelCount={4} withActions />;
}
