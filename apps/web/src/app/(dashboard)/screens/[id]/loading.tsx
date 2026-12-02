import { SimplePageSkeleton } from '@/components/shared/skeletons';

/** Route-level loading UI for `/screens/[id]` — see
 *  `apps/web/src/components/shared/skeletons.tsx` for the convention. The
 *  layout's own TanStack fetch (see `screens/[id]/layout.tsx`) renders its
 *  inline `<LoadingSpinner />` once mounted; this skeleton only covers the
 *  instant route-transition frame before that layout's JS chunk lands. */
export default function ScreenDetailLoading(): JSX.Element {
  return <SimplePageSkeleton panelCount={4} withActions />;
}
