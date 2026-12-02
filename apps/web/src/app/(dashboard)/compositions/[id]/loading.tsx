import { SimplePageSkeleton } from '@/components/shared/skeletons';

/** Route-level loading UI for `/compositions/[id]` — see
 *  `apps/web/src/components/shared/skeletons.tsx` for the convention. */
export default function CompositionDetailLoading(): JSX.Element {
  return <SimplePageSkeleton panelCount={3} withActions />;
}
