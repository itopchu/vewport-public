import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import enMessages from '../../../../messages/en.json';

vi.mock('@/lib/notify', () => ({
  notify: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { TakedownDialog } from '../TakedownDialog';
import { notify } from '@/lib/notify';

function renderWithIntl(ui: React.ReactElement): ReturnType<typeof render> {
  return render(
    <NextIntlClientProvider locale="en" messages={enMessages}>
      {ui}
    </NextIntlClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('TakedownDialog', () => {
  it('disable mode: confirm stays disabled until the reason is at least 5 chars', async () => {
    const onConfirm = vi.fn(async () => undefined);
    const { getByTestId } = renderWithIntl(
      <TakedownDialog
        open
        onOpenChange={() => undefined}
        targetType="media"
        targetLabel="logo.png"
        mode="disable"
        onConfirm={onConfirm}
      />,
    );

    const confirm = getByTestId('takedown-confirm') as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);

    const reason = getByTestId('takedown-reason') as HTMLTextAreaElement;
    await act(async () => {
      fireEvent.change(reason, { target: { value: 'bad' } });
    });
    expect(confirm.disabled).toBe(true);
    // Too-short hint surfaces once the user has typed something.
    expect(getByTestId('takedown-reason-error').textContent).not.toBe('');

    await act(async () => {
      fireEvent.change(reason, { target: { value: 'copyright violation' } });
    });
    expect(confirm.disabled).toBe(false);

    await act(async () => {
      fireEvent.click(confirm);
    });
    await waitFor(() => {
      expect(onConfirm).toHaveBeenCalledTimes(1);
    });
    expect(onConfirm).toHaveBeenCalledWith('copyright violation');
  });

  it('updates the live character counter as the reason is typed', async () => {
    const { getByTestId } = renderWithIntl(
      <TakedownDialog
        open
        onOpenChange={() => undefined}
        targetType="design"
        targetLabel="Menu board"
        mode="disable"
        onConfirm={async () => undefined}
      />,
    );

    expect(getByTestId('takedown-counter').textContent).toContain('0/1000');

    await act(async () => {
      fireEvent.change(getByTestId('takedown-reason'), {
        target: { value: 'abcdefgh' },
      });
    });
    expect(getByTestId('takedown-counter').textContent).toContain('8/1000');
  });

  it('enable mode: an empty reason is valid and confirms with undefined', async () => {
    const onConfirm = vi.fn(async () => undefined);
    const onOpenChange = vi.fn();
    const { getByTestId } = renderWithIntl(
      <TakedownDialog
        open
        onOpenChange={onOpenChange}
        targetType="screen"
        targetLabel="Lobby screen"
        mode="enable"
        onConfirm={onConfirm}
      />,
    );

    const confirm = getByTestId('takedown-confirm') as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);

    await act(async () => {
      fireEvent.click(confirm);
    });
    await waitFor(() => {
      expect(onConfirm).toHaveBeenCalledWith(undefined);
    });
    // Success path closes the dialog.
    await waitFor(() => {
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });
  });

  it('enable mode: a non-empty reason shorter than 5 chars blocks confirm', async () => {
    const onConfirm = vi.fn(async () => undefined);
    const { getByTestId } = renderWithIntl(
      <TakedownDialog
        open
        onOpenChange={() => undefined}
        targetType="org"
        targetLabel="Acme Corp"
        mode="enable"
        onConfirm={onConfirm}
      />,
    );

    const confirm = getByTestId('takedown-confirm') as HTMLButtonElement;
    await act(async () => {
      fireEvent.change(getByTestId('takedown-reason'), {
        target: { value: 'ok' },
      });
    });
    expect(confirm.disabled).toBe(true);
    await act(async () => {
      fireEvent.click(confirm);
    });
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('keeps the dialog open and toasts on a failed confirm', async () => {
    const onOpenChange = vi.fn();
    const onConfirm = vi.fn(async () => {
      throw new Error('boom');
    });
    const { getByTestId } = renderWithIntl(
      <TakedownDialog
        open
        onOpenChange={onOpenChange}
        targetType="media"
        targetLabel="logo.png"
        mode="disable"
        onConfirm={onConfirm}
      />,
    );

    await act(async () => {
      fireEvent.change(getByTestId('takedown-reason'), {
        target: { value: 'policy violation' },
      });
    });
    await act(async () => {
      fireEvent.click(getByTestId('takedown-confirm'));
    });

    await waitFor(() => {
      expect(notify.error).toHaveBeenCalled();
    });
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(notify.success).not.toHaveBeenCalled();
  });
});
