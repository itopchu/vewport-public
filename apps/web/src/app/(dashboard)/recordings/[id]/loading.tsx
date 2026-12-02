import { SimplePageSkeleton } from '@/components/shared/skeletons';

/** Route-level loading UI for `/recordings/[id]` — see
 *  `apps/web/src/components/shared/skeletons.tsx` for the convention. */
export default function RecordingDetailLoading(): JSX.Element {
  return <SimplePageSkeleton panelCount={2} withActions={false} />;
}
