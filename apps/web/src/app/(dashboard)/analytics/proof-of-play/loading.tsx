import { SimplePageSkeleton } from '@/components/shared/skeletons';

/** Route-level loading UI for `/analytics/proof-of-play` — see
 *  `apps/web/src/components/shared/skeletons.tsx` for the convention. */
export default function ProofOfPlayLoading(): JSX.Element {
  return <SimplePageSkeleton panelCount={1} withActions />;
}
