import { SimplePageSkeleton } from '@/components/shared/skeletons';

/** Route-level loading UI for `/settings/developer` — see
 *  `apps/web/src/components/shared/skeletons.tsx` for the convention. */
export default function DeveloperSettingsLoading(): JSX.Element {
  return <SimplePageSkeleton panelCount={2} withActions={false} />;
}
