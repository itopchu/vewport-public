import type { Metadata } from 'next';
import { PublicationReviewPage } from '@/components/agent/PublicationReviewPage';

export const metadata: Metadata = { title: 'Publication review' };

export default async function AgentPublicationPage({ params }: { params: Promise<{ id: string }> }): Promise<JSX.Element> {
  const { id } = await params;
  return <PublicationReviewPage planId={id} />;
}
