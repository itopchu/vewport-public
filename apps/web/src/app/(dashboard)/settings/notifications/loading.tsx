import { SimplePageSkeleton } from '@/components/shared/skeletons';

/** Route-level loading UI for `/settings/notifications` — see
 *  `apps/web/src/components/shared/skeletons.tsx` for the convention. */
export default function NotificationsSettingsLoading(): JSX.Element {
  return <SimplePageSkeleton panelCount={2} withActions={false} />;
}
