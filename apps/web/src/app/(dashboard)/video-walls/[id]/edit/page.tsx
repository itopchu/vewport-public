'use client';

/**
 * `/video-walls/[id]/edit` — the drag-and-drop layout editor.
 *
 * Mirrors the detail page: a client component reading the dynamic
 * segment via `useParams` (the project targets React 18.3, which ships
 * no stable `use()` hook). All editor logic lives in `<VideoWallEditor>`.
 */

import { useParams } from 'next/navigation';
import { VideoWallEditor } from '@/components/video-walls/editor/VideoWallEditor';

export default function VideoWallEditPage(): JSX.Element {
  const routeParams = useParams<{ id: string }>();
  const id = routeParams?.id ?? '';
  return <VideoWallEditor id={id} />;
}
