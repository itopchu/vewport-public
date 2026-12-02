import type { Metadata } from 'next';
import { DesignerShell } from '@/components/designer/DesignerShell';
import { uuidRegex } from '@/components/designer/designer-utils';

export const metadata: Metadata = { title: 'Designer' };

const DEMO_ID = '00000000-0000-4000-8000-000000000000';

interface DesignerPageProps {
  params: Promise<{ id: string }>;
}

export default async function DesignerPage(props: DesignerPageProps): Promise<JSX.Element> {
  const params = await props.params;
  const rawId = params.id;
  const isValid = rawId === DEMO_ID || uuidRegex.test(rawId);
  const designId = isValid ? rawId : DEMO_ID;
  return <DesignerShell designId={designId} />;
}
