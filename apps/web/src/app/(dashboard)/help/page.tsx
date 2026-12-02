import type { Metadata } from 'next';
import { HelpCenter } from '@/components/help/HelpCenter';

export const metadata: Metadata = { title: 'Help' };

/**
 * In-app help index (item 18 link target). NOT a full docs site — a thin
 * route that surfaces the USER-GUIDE topics, deep-link anchors used by the
 * empty-state "Learn more" links, and tour relaunchers. Each topic now opens
 * its guide IN-APP at `/help/<slug>`, rendered from the markdown bundled under
 * `src/content/user-guide/*` (copied from `docs/USER-GUIDE/*`) so operators
 * never leave the app. `NEXT_PUBLIC_DOCS_BASE_URL` remains an optional
 * external-mirror override.
 */
export default function HelpPage(): JSX.Element {
  return <HelpCenter />;
}
