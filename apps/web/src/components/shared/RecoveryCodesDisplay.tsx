'use client';

import { Copy, Download, Printer } from 'lucide-react';
import { notify } from '@/lib/notify';
import { Button } from '@/components/shared/button';

export interface RecoveryCodesDisplayProps {
  codes: string[];
  copyLabel: string;
  downloadLabel: string;
  printLabel: string;
  /** `notify.success` message after a successful clipboard write. */
  copiedMessage: string;
  /** `notify.error` message on clipboard failure — must tell the user the
   *  codes are still visible above and point at Download/Print, since this
   *  is the one screen where losing that text locks an account out. */
  copyFailedMessage: string;
  /** Heading + document title for the print window. */
  printTitle: string;
  /** `notify.error` message when the print popup is blocked. */
  printBlockedMessage: string;
  /** Downloaded filename. Defaults to `vewport-recovery-codes.txt`. */
  fileName?: string;
  /** `data-testid` prefix for the list + the three action buttons. */
  testIdPrefix?: string;
}

function escapeHtml(input: string): string {
  const map: Record<string, string> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  };
  return input.replace(/[&<>"']/g, (ch) => map[ch] as string);
}

/**
 * Recovery-code list + Copy/Download/Print actions. Extracted (REUSABILITY
 * Rule 14) on its 3rd consumer — TwoFactorSettingsCard's enrollment step,
 * its regenerate-codes panel, and the admin mandatory-enrollment page all
 * hand-rolled the same `<ul>` grid + a lone Copy button (UX_PROGRAM_2026-08
 * Phase 5, ADR 192).
 *
 * Print opens an isolated `about:blank` window and writes a minimal
 * print-only document into it rather than relying on a page-wide
 * `@media print` stylesheet — the codes card sits inside app chrome
 * (sidebar, dialogs) this component has no authority to hide.
 */
export function RecoveryCodesDisplay({
  codes,
  copyLabel,
  downloadLabel,
  printLabel,
  copiedMessage,
  copyFailedMessage,
  printTitle,
  printBlockedMessage,
  fileName = 'vewport-recovery-codes.txt',
  testIdPrefix,
}: RecoveryCodesDisplayProps): JSX.Element {
  async function handleCopy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(codes.join('\n'));
      notify.success(copiedMessage);
    } catch {
      notify.error(copyFailedMessage);
    }
  }

  function handleDownload(): void {
    const blob = new Blob([codes.join('\n') + '\n'], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  }

  function handlePrint(): void {
    const printWindow = window.open('', '_blank', 'noopener,noreferrer,width=480,height=640');
    if (!printWindow) {
      notify.error(printBlockedMessage);
      return;
    }
    const items = codes.map((c) => `<li>${escapeHtml(c)}</li>`).join('');
    printWindow.document.write(
      '<!doctype html><html><head><meta charset="utf-8" />' +
        `<title>${escapeHtml(printTitle)}</title>` +
        '<style>body{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;padding:2rem;color:#111}' +
        'h1{font-size:1rem;margin:0 0 1rem}' +
        'ul{list-style:none;padding:0;margin:0;display:grid;grid-template-columns:1fr 1fr;gap:.5rem;font-size:1rem;letter-spacing:.02em}' +
        '</style></head><body>' +
        `<h1>${escapeHtml(printTitle)}</h1><ul>${items}</ul>` +
        '</body></html>',
    );
    printWindow.document.close();
    printWindow.focus();
    printWindow.print();
  }

  return (
    <div className="space-y-2">
      <ul
        className="grid grid-cols-2 gap-1 rounded-md bg-bg-tertiary p-3 font-mono text-sm"
        data-testid={testIdPrefix ? `${testIdPrefix}-list` : undefined}
      >
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void handleCopy()}
          data-testid={testIdPrefix ? `${testIdPrefix}-copy` : undefined}
        >
          <Copy className="h-4 w-4" aria-hidden />
          <span>{copyLabel}</span>
        </Button>
        <Button
          variant="secondary"
          size="sm"
          onClick={handleDownload}
          data-testid={testIdPrefix ? `${testIdPrefix}-download` : undefined}
        >
          <Download className="h-4 w-4" aria-hidden />
          <span>{downloadLabel}</span>
        </Button>
        <Button
          variant="secondary"
          size="sm"
          onClick={handlePrint}
          data-testid={testIdPrefix ? `${testIdPrefix}-print` : undefined}
        >
          <Printer className="h-4 w-4" aria-hidden />
          <span>{printLabel}</span>
        </Button>
      </div>
    </div>
  );
}
