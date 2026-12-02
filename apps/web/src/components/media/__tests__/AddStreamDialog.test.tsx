import * as React from 'react';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { MediaType, StreamProtocol } from '@vewport/shared-types';
import enMessages from '../../../../messages/en.json';

/** Render under the en-locale i18n provider (the dialog uses useTranslations). */
function renderWithIntl(ui: React.ReactElement): ReturnType<typeof render> {
  return render(
    <NextIntlClientProvider locale="en" messages={enMessages}>
      {ui}
    </NextIntlClientProvider>,
  );
}

// Mock the media API BEFORE importing the component.
vi.mock('@/lib/media-api', () => ({
  addStream: vi.fn(async () => ({
    asset: {
      id: 'asset-1',
      fileName: 'stream',
      type: MediaType.VIDEO,
    },
    connection: null,
  })),
}));

// Mock sonner so toast calls don't blow up in jsdom.
vi.mock('@/lib/notify', () => ({
  notify: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { AddStreamDialog } from '../AddStreamDialog';
import * as mediaApi from '@/lib/media-api';

const addStreamMock = mediaApi.addStream as unknown as Mock;

beforeEach(() => {
  addStreamMock.mockClear();
});

afterEach(() => {
  cleanup();
});

describe('AddStreamDialog — embed-URL guard', () => {
  it('blocks submit + shows a guidance warning for a YouTube URL', async () => {
    const { getByTestId, queryByTestId } = renderWithIntl(
      <AddStreamDialog open onOpenChange={() => undefined} />,
    );

    const urlInput = getByTestId('stream-url-input') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(urlInput, {
        target: { value: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
      });
    });

    // Inline warning appears and the submit button is disabled.
    expect(queryByTestId('stream-embed-warning')).not.toBeNull();
    expect((getByTestId('stream-submit') as HTMLButtonElement).disabled).toBe(true);

    // Even if forced, handleSubmit must not call the API.
    await act(async () => {
      fireEvent.click(getByTestId('stream-submit'));
    });
    expect(addStreamMock).not.toHaveBeenCalled();
  });

  it('rejects a youtu.be short link too', async () => {
    const { getByTestId, queryByTestId } = renderWithIntl(
      <AddStreamDialog open onOpenChange={() => undefined} />,
    );
    const urlInput = getByTestId('stream-url-input') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(urlInput, { target: { value: 'https://youtu.be/abc123' } });
    });
    expect(queryByTestId('stream-embed-warning')).not.toBeNull();
    expect((getByTestId('stream-submit') as HTMLButtonElement).disabled).toBe(true);
  });

  it('accepts a genuine HLS stream URL and calls addStream', async () => {
    const { getByTestId, queryByTestId } = renderWithIntl(
      <AddStreamDialog open onOpenChange={() => undefined} />,
    );

    const urlInput = getByTestId('stream-url-input') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(urlInput, {
        target: { value: 'https://cdn.example.com/live/stream.m3u8' },
      });
    });

    // No embed warning, submit enabled.
    expect(queryByTestId('stream-embed-warning')).toBeNull();
    expect((getByTestId('stream-submit') as HTMLButtonElement).disabled).toBe(false);

    await act(async () => {
      fireEvent.click(getByTestId('stream-submit'));
    });

    await waitFor(() => {
      expect(addStreamMock).toHaveBeenCalledTimes(1);
    });
    expect(addStreamMock).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://cdn.example.com/live/stream.m3u8',
        protocol: StreamProtocol.HLS,
      }),
    );
  });
});
