import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { MediaAssetStatus, MediaType, type MediaAsset } from '@vewport/shared-types';
import enMessages from '../../../../messages/en.json';

function renderWithIntl(ui: React.ReactElement): ReturnType<typeof render> {
  return render(
    <NextIntlClientProvider locale="en" messages={enMessages}>
      {ui}
    </NextIntlClientProvider>,
  );
}

// Keep the signed-URL hook deterministic — hand back a usable URL and never
// "forbidden" so the preview renders its real media element.
vi.mock('@/hooks/useSignedMediaUrl', () => ({
  useSignedMediaUrl: () => ({
    url: 'https://cdn.example/audio.mp3',
    thumbnailUrl: null,
    forbidden: false,
    refreshing: false,
    error: null,
  }),
}));

// The media-api module is stubbed: MediaPreviewModal imports reprocessMedia,
// UploadDropzone imports uploadMedia + PRESIGNED_UPLOAD_THRESHOLD_BYTES.
vi.mock('@/lib/media-api', () => ({
  PRESIGNED_UPLOAD_THRESHOLD_BYTES: 200 * 1024 * 1024,
  uploadMedia: vi.fn(),
  reprocessMedia: vi.fn(async () => ({ jobId: 'job-1' })),
}));

vi.mock('@/lib/notify', () => ({
  notify: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { MediaPreviewModal } from '../MediaPreviewModal';
import { UploadDropzone } from '../UploadDropzone';

function makeAudioAsset(): MediaAsset {
  return {
    id: 'audio-1',
    fileName: 'jingle.mp3',
    originalName: 'jingle.mp3',
    mediaType: MediaType.AUDIO,
    mimeType: 'audio/mpeg',
    fileSize: 2048,
    width: null,
    height: null,
    duration: null,
    url: 'https://cdn.example/audio.mp3',
    thumbnailUrl: null,
    status: MediaAssetStatus.READY,
    tags: [],
    optimizedVariants: null,
    disabledAt: null,
    disabledReason: null,
    folderId: null,
  } as unknown as MediaAsset;
}

afterEach(() => {
  cleanup();
});

describe('MediaPreviewModal — audio', () => {
  it('renders a native <audio> element for an AUDIO asset (not a <video>)', () => {
    const { getByTestId, queryByTestId } = renderWithIntl(
      <MediaPreviewModal asset={makeAudioAsset()} open onOpenChange={() => undefined} />,
    );

    const audio = getByTestId('media-preview-audio');
    expect(audio.tagName).toBe('AUDIO');
    expect(audio.getAttribute('src')).toBe('https://cdn.example/audio.mp3');
    // The video branch must not also render for an audio asset.
    expect(queryByTestId('media-preview-video')).toBeNull();
    // No optimization-variants section for non-image types.
    expect(queryByTestId('media-optimized-variants')).toBeNull();
  });
});

describe('UploadDropzone — audio acceptance', () => {
  // react-dropzone renders the accept config onto the hidden file input's
  // `accept` attribute (MIME types + extensions, comma-joined). Asserting on
  // it verifies audio uploads are accepted without simulating a full drop —
  // the async upload pump is covered by the component's own SA-2 tests.
  it('accepts audio files — the input accept list includes the audio types', () => {
    const { getByTestId } = renderWithIntl(<UploadDropzone />);
    const accept = getByTestId('media-upload-input').getAttribute('accept') ?? '';

    for (const type of ['audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/mp4', 'audio/aac']) {
      expect(accept).toContain(type);
    }
    for (const ext of ['.mp3', '.wav', '.ogg', '.m4a', '.aac']) {
      expect(accept).toContain(ext);
    }
  });

  it('still restricts to media types — a non-accepted type is not in the accept list', () => {
    const { getByTestId } = renderWithIntl(<UploadDropzone />);
    const accept = getByTestId('media-upload-input').getAttribute('accept') ?? '';

    expect(accept).not.toContain('text/plain');
    expect(accept).not.toContain('application/pdf');
  });
});
