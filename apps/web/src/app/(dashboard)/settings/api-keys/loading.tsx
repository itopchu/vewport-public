import { SimplePageSkeleton } from '@/components/shared/skeletons';

/** Route-level loading UI for `/settings/api-keys` — see
 *  `apps/web/src/components/shared/skeletons.tsx` for the convention. */
export default function ApiKeysSettingsLoading(): JSX.Element {
  return <SimplePageSkeleton panelCount={1} withActions={false} />;
}
