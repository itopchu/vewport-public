import { SimplePageSkeleton } from '@/components/shared/skeletons';

/** Route-level loading UI for `/video-walls/[id]/edit` — see
 *  `apps/web/src/components/shared/skeletons.tsx` for the convention. */
export default function VideoWallEditLoading(): JSX.Element {
  return <SimplePageSkeleton panelCount={1} withActions />;
}
