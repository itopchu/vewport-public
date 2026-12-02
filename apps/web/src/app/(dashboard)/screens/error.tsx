'use client';

/**
 * Error boundary for the screens SECTION.
 *
 * `screens/[id]/error.tsx` cannot catch a throw from `screens/[id]/layout.tsx`
 * — Next.js routes a layout's own error to the PARENT segment's boundary, by
 * design, so the shared nav a boundary renders alongside can't be the thing
 * that crashed. The settings split moved the screen fetch, `ScreenDetailTopBar`
 * and `ScreenDetailNav` out of `page.tsx` and into that layout, taking them
 * outside the detail boundary with it. Without this file they escape all the
 * way to `(dashboard)/error.tsx` and blank the whole dashboard section — the
 * exact outcome the detail boundary exists to prevent.
 *
 * Back target is the dashboard, not `/screens`: this boundary also covers the
 * screens list itself, so pointing "back" at the route that just threw would
 * loop.
 */
import { SectionError } from '@/components/shared/section-error';

export default function ScreensSectionError(props: {
  error: Error & { digest?: string };
  reset: () => void;
}): JSX.Element {
  return <SectionError {...props} />;
}
