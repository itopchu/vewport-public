/**
 * Recordings entry picker (owner #13) — tests for the screen arm and the
 * option step. The picker records ONLY via the existing screen-capture
 * endpoint (recordScreen); the design/other options are links/explainers.
 */
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NextIntlClientProvider } from 'next-intl';
import enMessages from '../../../../../messages/en.json';
import type { Screen } from '@vewport/shared-types';
import { ApiError } from '@/lib/api-client';

const toastErrorMock = vi.fn();
vi.mock('@/lib/notify', () => ({
  notify: {
    success: vi.fn(),
    error: (...args: unknown[]) => toastErrorMock(...args),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

const pushMock = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock, replace: vi.fn(), refresh: vi.fn() }),
}));

vi.mock('next/link', () => {
  const Link = React.forwardRef<
    HTMLAnchorElement,
    React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }
  >(({ href, children, ...rest }, ref) => (
    <a ref={ref} href={href} {...rest}>
      {children}
    </a>
  ));
  Link.displayName = 'NextLinkMock';
  return { default: Link };
});

vi.mock('@/lib/screens-api', () => ({
  listAllScreens: vi.fn(),
  recordScreen: vi.fn(),
}));

import { NewRecordingDialog } from '../new-recording-dialog';
import * as screensApi from '@/lib/screens-api';

const listAllScreensMock = screensApi.listAllScreens as unknown as Mock;
const recordScreenMock = screensApi.recordScreen as unknown as Mock;

function makeScreen(overrides: Partial<Screen>): Screen {
  return {
    id: 'screen-1',
    organizationId: 'org-1',
    name: 'Lobby',
    slug: 'lobby',
    orientation: 'landscape',
    resolutionW: 1920,
    resolutionH: 1080,
    status: 'online',
    enabled: true,
    isSample: false,
    lastSeenAt: null,
    lastIp: null,
    ...overrides,
  } as unknown as Screen;
}

function renderDialog(): ReturnType<typeof render> {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: 0 },
      mutations: { retry: false },
    },
  });
  return render(
    <NextIntlClientProvider locale="en" messages={enMessages}>
      <QueryClientProvider client={client}>
        <NewRecordingDialog open onOpenChange={vi.fn()} />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

async function pickScreenArm(
  findByTestId: (id: string) => Promise<HTMLElement>,
): Promise<void> {
  await act(async () => {
    fireEvent.click(await findByTestId('new-recording-option-screen'));
  });
}

beforeEach(() => {
  listAllScreensMock.mockReset();
  recordScreenMock.mockReset();
  toastErrorMock.mockReset();
  pushMock.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('NewRecordingDialog', () => {
  it('renders the three record surfaces on the choose step', async () => {
    const { findByTestId, queryByTestId } = renderDialog();
    await findByTestId('new-recording-option-screen');
    expect(queryByTestId('new-recording-option-design')).not.toBeNull();
    expect(queryByTestId('new-recording-option-other')).not.toBeNull();
    // The screen list is not requested until the screen arm is chosen.
    expect(listAllScreensMock).not.toHaveBeenCalled();
  });

  it('screen arm calls recordScreen with the chosen id + duration', async () => {
    listAllScreensMock.mockResolvedValue([
      makeScreen({ id: 'screen-1', name: 'Lobby' }),
      makeScreen({ id: 'screen-2', name: 'Cafeteria' }),
    ]);
    recordScreenMock.mockResolvedValue({ id: 'rec-1' });

    const { findByTestId } = renderDialog();
    await pickScreenArm(findByTestId);

    const select = (await findByTestId(
      'new-recording-screen-select',
    )) as HTMLSelectElement;
    await act(async () => {
      fireEvent.change(select, { target: { value: 'screen-2' } });
    });

    const duration = (await findByTestId(
      'new-recording-duration',
    )) as HTMLSelectElement;
    await act(async () => {
      fireEvent.change(duration, { target: { value: '60' } });
    });

    await act(async () => {
      fireEvent.click(await findByTestId('new-recording-start'));
    });

    await waitFor(() => {
      expect(recordScreenMock).toHaveBeenCalledWith('screen-2', 60);
    });
  });

  it('surfaces the over-quota toast when the recorder returns 403', async () => {
    listAllScreensMock.mockResolvedValue([
      makeScreen({ id: 'screen-1', name: 'Lobby' }),
    ]);
    recordScreenMock.mockRejectedValue(
      new ApiError(403, 'STORAGE_QUOTA_EXCEEDED', 'over quota', null),
    );

    const { findByTestId } = renderDialog();
    await pickScreenArm(findByTestId);

    const select = (await findByTestId(
      'new-recording-screen-select',
    )) as HTMLSelectElement;
    await act(async () => {
      fireEvent.change(select, { target: { value: 'screen-1' } });
    });
    await act(async () => {
      fireEvent.click(await findByTestId('new-recording-start'));
    });

    await waitFor(() => {
      // The dialog reuses the existing screen-record toast strings.
      expect(toastErrorMock).toHaveBeenCalledWith(
        enMessages.screens.detail.record.toast.quotaExceeded,
      );
    });
  });

  it('shows an empty note and disables start when the org has no screens', async () => {
    listAllScreensMock.mockResolvedValue([]);

    const { findByTestId } = renderDialog();
    await pickScreenArm(findByTestId);

    await findByTestId('new-recording-no-screens');
    const start = (await findByTestId(
      'new-recording-start',
    )) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    expect(recordScreenMock).not.toHaveBeenCalled();
  });
});
