import type { Metadata } from 'next';
import { InvitationsInbox } from '@/components/membership/InvitationsInbox';

export const metadata: Metadata = {
  title: 'Invitations',
};

/**
 * ADR 182 — cross-org invitation inbox + "find your team" discovery.
 * The heavy lifting (TanStack queries, accept/decline, request-to-join)
 * lives in the client component; this route is a thin server wrapper.
 */
export default function InvitationsPage(): JSX.Element {
  return <InvitationsInbox />;
}
