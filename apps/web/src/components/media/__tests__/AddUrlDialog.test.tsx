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
import { MediaType } from '@vewport/shared-types';
import enMessages from '../../../../messages/en.json';

function renderWithIntl(ui: React.ReactElement): ReturnType<typeof render> {
  return render(
    <NextIntlClientProvider locale="en" messages={enMessages}>
      {ui}
    </NextIntlClientProvider>,
  );
}

vi.mock('@/lib/media-api', () => ({
  addEmbedMedia: vi.fn(async () => ({
    id: 'embed-1',
    fileName: 'YouTube embed',
    type: MediaType.VIDEO,
  })),
}));

vi.mock('@/lib/notify', () => ({
  notify: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { AddUrlDialog } from '../AddUrlDialog';
import * as mediaApi from '@/lib/media-api';

const addEmbedMock = mediaApi.addEmbedMedia as unknown as Mock;

beforeEach(() => {
  addEmbedMock.mockClear();
});

afterEach(() => {
  cleanup();
});

describe('AddUrlDialog', () => {
  it('shows a YouTube provider label once a watch URL is typed', async () => {
    const { getByTestId } = renderWithIntl(
      <AddUrlDialog open onOpenChange={() => undefined} />,
    );

    const input = getByTestId('add-url-input') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(input, {
        target: { value: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
      });
    });

    const detected = getByTestId('add-url-detected');
    expect(detected.getAttribute('data-provider')).toBe('youtube');
  });

  it('calls addEmbedMedia + closes on a valid embed submit', async () => {
    const onOpenChange = vi.fn();
    const { getByTestId } = renderWithIntl(
      <AddUrlDialog open onOpenChange={onOpenChange} />,
    );

    const input = getByTestId('add-url-input') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(input, {
        target: { value: 'https://vimeo.com/12345678' },
      });
    });

    await act(async () => {
      fireEvent.click(getByTestId('add-url-submit'));
    });

    await waitFor(() => {
      expect(addEmbedMock).toHaveBeenCalledTimes(1);
    });
    expect(addEmbedMock).toHaveBeenCalledWith('https://vimeo.com/12345678', {
      tags: undefined,
    });
    await waitFor(() => {
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });
  });

  it('rejects a non-URL string with an inline error and does not call the API', async () => {
    const { getByTestId, queryByTestId } = renderWithIntl(
      <AddUrlDialog open onOpenChange={() => undefined} />,
    );

    const input = getByTestId('add-url-input') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(input, { target: { value: 'not a url' } });
    });

    await act(async () => {
      fireEvent.click(getByTestId('add-url-submit'));
    });

    expect(queryByTestId('add-url-error')).not.toBeNull();
    expect(addEmbedMock).not.toHaveBeenCalled();
  });
});
