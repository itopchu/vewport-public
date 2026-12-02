import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { RecoveryCodesDisplay } from '../RecoveryCodesDisplay';

const notifySuccess = vi.fn();
const notifyError = vi.fn();

vi.mock('@/lib/notify', () => ({
  notify: {
    success: (...args: unknown[]) => notifySuccess(...args),
    error: (...args: unknown[]) => notifyError(...args),
  },
}));

const CODES = ['abcd-1234', 'efgh-5678', 'ijkl-9012'];

// jsdom's `Blob` doesn't implement `.text()`/`.arrayBuffer()`; FileReader is
// the one blob-reading API jsdom does support.
function readBlobAsText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

function renderDisplay(): void {
  render(
    <RecoveryCodesDisplay
      codes={CODES}
      copyLabel="Copy all codes"
      downloadLabel="Download codes"
      printLabel="Print codes"
      copiedMessage="Recovery codes copied"
      copyFailedMessage="Copy failed. Your codes are still shown above."
      printTitle="Vewport recovery codes"
      printBlockedMessage="Couldn't open the print window."
      testIdPrefix="recovery"
    />,
  );
}

describe('RecoveryCodesDisplay — download', () => {
  let createObjectURL: ReturnType<typeof vi.fn>;
  let revokeObjectURL: ReturnType<typeof vi.fn>;
  let anchorClick: ReturnType<typeof vi.fn<() => void>>;
  let capturedBlob: Blob | null;
  let capturedDownloadName: string | null;

  beforeEach(() => {
    capturedBlob = null;
    capturedDownloadName = null;
    anchorClick = vi.fn();

    createObjectURL = vi.fn();
    createObjectURL.mockImplementation((...args: unknown[]) => {
      capturedBlob = args[0] as Blob;
      return 'blob:mock-url';
    });
    revokeObjectURL = vi.fn();
    // jsdom doesn't implement createObjectURL/revokeObjectURL.
    URL.createObjectURL = createObjectURL as unknown as typeof URL.createObjectURL;
    URL.revokeObjectURL = revokeObjectURL as unknown as typeof URL.revokeObjectURL;

    const realCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const el = realCreateElement(tag);
      if (tag === 'a') {
        Object.defineProperty(el, 'click', {
          value: () => {
            capturedDownloadName = (el as HTMLAnchorElement).download;
            anchorClick();
          },
        });
      }
      return el;
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('downloads a .txt Blob containing exactly the codes, one per line', async () => {
    renderDisplay();
    fireEvent.click(screen.getByTestId('recovery-download'));

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(capturedBlob).not.toBeNull();
    expect(capturedBlob?.type).toBe('text/plain');

    const text = await readBlobAsText(capturedBlob!);
    expect(text).toBe('abcd-1234\nefgh-5678\nijkl-9012\n');
    expect(anchorClick).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-url');
  });

  it('uses the default filename when none is supplied', () => {
    renderDisplay();
    fireEvent.click(screen.getByTestId('recovery-download'));
    expect(capturedDownloadName).toBe('vewport-recovery-codes.txt');
  });
});

describe('RecoveryCodesDisplay — copy', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    notifySuccess.mockClear();
    notifyError.mockClear();
  });

  it('shows a real, actionable error (not just "Copy failed") when the clipboard write rejects', async () => {
    Object.assign(navigator, {
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    });
    renderDisplay();
    fireEvent.click(screen.getByTestId('recovery-copy'));
    await vi.waitFor(() => expect(notifyError).toHaveBeenCalledTimes(1));
    const [message] = notifyError.mock.calls[0] as [string];
    expect(message).toBe('Copy failed. Your codes are still shown above.');
    expect(message.length).toBeGreaterThan('Copy failed'.length);
    // The codes must still be on screen — this is the whole point.
    expect(screen.getByText('abcd-1234')).toBeTruthy();
  });

  it('notifies success on a working clipboard write', async () => {
    Object.assign(navigator, {
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    renderDisplay();
    fireEvent.click(screen.getByTestId('recovery-copy'));
    await vi.waitFor(() => expect(notifySuccess).toHaveBeenCalledWith('Recovery codes copied'));
  });
});

describe('RecoveryCodesDisplay — print', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    notifyError.mockClear();
  });

  it('shows a real error when the print popup is blocked', () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    renderDisplay();
    fireEvent.click(screen.getByTestId('recovery-print'));
    expect(notifyError).toHaveBeenCalledWith("Couldn't open the print window.");
  });

  it('writes the codes into the opened print window and calls print()', () => {
    const printSpy = vi.fn();
    const writeSpy = vi.fn();
    const fakeWindow = {
      document: { write: writeSpy, close: vi.fn() },
      focus: vi.fn(),
      print: printSpy,
    };
    vi.spyOn(window, 'open').mockReturnValue(fakeWindow as unknown as Window);
    renderDisplay();
    fireEvent.click(screen.getByTestId('recovery-print'));
    expect(writeSpy).toHaveBeenCalledTimes(1);
    const html = writeSpy.mock.calls[0]![0] as string;
    expect(html).toContain('abcd-1234');
    expect(html).toContain('Vewport recovery codes');
    expect(printSpy).toHaveBeenCalledTimes(1);
  });
});
