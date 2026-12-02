import type { Metadata } from 'next';
import { CompositionEditor } from '@/components/compositions/editor/CompositionEditor';

export const metadata: Metadata = { title: 'Composer' };

interface CompositionEditorPageProps {
  params: Promise<{ id: string }>;
}

export default async function CompositionEditorPage(
  props: CompositionEditorPageProps,
): Promise<JSX.Element> {
  const { id } = await props.params;
  return <CompositionEditor id={id} />;
}
