import { SimplePageSkeleton } from '@/components/shared/skeletons';

/** Route-level loading UI for `/help/[slug]` — see
 *  `apps/web/src/components/shared/skeletons.tsx` for the convention. */
export default function HelpArticleLoading(): JSX.Element {
  return <SimplePageSkeleton panelCount={1} withActions={false} />;
}
