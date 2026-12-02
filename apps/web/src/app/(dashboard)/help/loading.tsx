import { SimplePageSkeleton } from '@/components/shared/skeletons';

/** Route-level loading UI for `/help` — see
 *  `apps/web/src/components/shared/skeletons.tsx` for the convention. */
export default function HelpLoading(): JSX.Element {
  return <SimplePageSkeleton panelCount={3} withActions={false} />;
}
