'use client';

import { useMemo, useState } from 'react';
import { AlertTriangle, Loader2, ShieldCheck, Star, Trash2, Type } from 'lucide-react';
import { MediaType, MediaAssetStatus } from '@vewport/shared-types';
import {
  useAdminOrgs,
  useAdminOrgMediaList,
  useGlobalFonts,
  usePromoteFont,
  useDemoteFont,
} from '@/hooks/useAdmin';
import { useDateFormatter } from '@/hooks/useDateFormatter';
import { formatErrorMessage } from '@/lib/utils';
import { QueryError } from '@/components/shared/query-error';

/**
 * Global fonts (ADR 185, hardened by ADR 186) — SUPER_ADMIN promotes an org's
 * uploaded font to a GLOBAL font available to every org's designer picker and
 * player. Two halves: a table of current global fonts (with Demote), and a
 * promote form (pick an org → pick one of its uploaded fonts → Promote). Every
 * mutation is platform-audited server-side.
 *
 * Promoting COPIES the font into Vewport's own platform workspace, so the source
 * org can later delete the font — or the whole account — without taking it away
 * from every org using it. The table therefore surfaces two states the operator
 * must be able to act on: a source org that no longer exists (fine — the copy is
 * ours), and a LEGACY pre-ADR-186 row that still lives in the customer's org and
 * would die with it (fixed by "Secure", which is just a re-promote).
 *
 * Internal tool — English only, not i18n'd (the Growth/Users/Admins precedent).
 */
export function FontsTab(): JSX.Element {
  const { formatDateTime } = useDateFormatter();

  const globals = useGlobalFonts();
  const orgs = useAdminOrgs();
  const promote = usePromoteFont();
  const demote = useDemoteFont();

  const [orgId, setOrgId] = useState<string>('');
  const [assetId, setAssetId] = useState<string>('');

  // The chosen org's uploaded FONT assets (first page is plenty for a picker).
  const orgFonts = useAdminOrgMediaList(orgId || null, {
    mediaType: MediaType.FONT,
  });
  const fontOptions = useMemo(() => {
    const rows = orgFonts.data?.pages.flatMap((p) => p.data) ?? [];
    // Only READY fonts are promotable (matches the server's 400 guard).
    return rows.filter((r) => r.status === MediaAssetStatus.READY);
  }, [orgFonts.data]);

  const canPromote = orgId !== '' && assetId !== '' && !promote.isPending;

  const handlePromote = (): void => {
    if (!canPromote) return;
    promote.mutate(assetId, {
      onSuccess: () => setAssetId(''),
    });
  };

  return (
    <div className="space-y-8">
      <header className="flex items-start gap-3">
        <Type className="mt-0.5 h-5 w-5 shrink-0 text-accent-primary" />
        <div>
          <h2 className="text-lg font-semibold text-text-primary">Global fonts</h2>
          <p className="mt-1 text-sm text-text-secondary">
            Promote an org&apos;s uploaded font to a global font available to every
            org&apos;s designer and screens. It never overrides an org&apos;s own
            same-named font. Promoting copies the file into Vewport&apos;s own
            workspace, so the font keeps working even if the source org deletes it
            or closes the account. Every promote/demote is audited.
          </p>
        </div>
      </header>

      {/* ---- Promote a font ---- */}
      <section className="space-y-3 rounded-md border border-border bg-bg-tertiary p-4">
        <h3 className="text-sm font-medium text-text-primary">Promote a font</h3>
        <div className="flex flex-wrap items-end gap-3">
          {/* w-full below sm: the 16rem floor alone overflows a 390px viewport. */}
          <label className="flex w-full flex-col gap-1 text-sm sm:w-auto">
            <span className="text-text-secondary">Organization</span>
            <select
              className="w-full rounded-md border border-border bg-bg-secondary px-3 py-2 text-sm text-text-primary sm:w-auto sm:min-w-[16rem]"
              value={orgId}
              onChange={(e) => {
                setOrgId(e.target.value);
                setAssetId('');
              }}
            >
              <option value="">Select an org…</option>
              {(orgs.data ?? []).map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>

          <label className="flex w-full flex-col gap-1 text-sm sm:w-auto">
            <span className="text-text-secondary">Font</span>
            <select
              className="w-full rounded-md border border-border bg-bg-secondary px-3 py-2 text-sm text-text-primary disabled:opacity-50 sm:w-auto sm:min-w-[16rem]"
              value={assetId}
              disabled={orgId === '' || orgFonts.isLoading}
              onChange={(e) => setAssetId(e.target.value)}
            >
              <option value="">
                {orgId === ''
                  ? 'Pick an org first'
                  : orgFonts.isLoading
                    ? 'Loading fonts…'
                    : fontOptions.length === 0
                      ? 'This org has no uploaded fonts'
                      : 'Select a font…'}
              </option>
              {fontOptions.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.fileName}
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            onClick={handlePromote}
            disabled={!canPromote}
            className="inline-flex items-center gap-2 rounded-md bg-accent-primary px-4 py-2 text-sm font-medium text-accent-primary-fg disabled:cursor-not-allowed disabled:opacity-50"
          >
            {promote.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Star className="h-4 w-4" />
            )}
            Promote to global
          </button>
        </div>
        {promote.isError && (
          <p className="text-sm text-status-error" role="alert">
            {formatErrorMessage(promote.error)}
          </p>
        )}
      </section>

      {/* ---- Current global fonts ---- */}
      <section className="space-y-3">
        <h3 className="text-sm font-medium text-text-primary">
          Current global fonts
        </h3>
        {globals.isLoading ? (
          <div className="flex items-center gap-2 py-6 text-sm text-text-secondary">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading…
          </div>
        ) : globals.isError ? (
          <QueryError
            testId="admin-fonts-error"
            message="Couldn't load global fonts."
            error={globals.error}
            onRetry={globals.refetch}
          />
        ) : (globals.data ?? []).length === 0 ? (
          <p className="rounded-md border border-border bg-bg-tertiary p-4 text-sm text-text-secondary">
            No global fonts yet. Promote one above.
          </p>
        ) : (
          <div className="overflow-x-auto rounded-md border border-border">
            <table className="w-full min-w-[40rem] text-left text-sm">
              <thead className="bg-bg-tertiary text-text-secondary">
                <tr>
                  <th className="px-4 py-2 font-medium">Family</th>
                  <th className="px-4 py-2 font-medium">Format</th>
                  <th className="px-4 py-2 font-medium">Source org</th>
                  <th className="px-4 py-2 font-medium">Added</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody>
                {(globals.data ?? []).map((f) => (
                  <tr key={f.id} className="border-t border-border">
                    <td className="px-4 py-2 text-text-primary">
                      <span className="flex items-center gap-2">
                        {f.family}
                        {!f.platformOwned && (
                          <span
                            className="inline-flex items-center gap-1 rounded-full border border-status-warning px-2 py-0.5 text-xs text-status-warning"
                            title="Still stored in the source org — deleting that org would remove this font from every workspace. Use Secure to copy it into Vewport's."
                          >
                            <AlertTriangle className="h-3 w-3" /> Legacy
                          </span>
                        )}
                      </span>
                    </td>
                    <td className="px-4 py-2 uppercase text-text-secondary">
                      {f.format}
                    </td>
                    <td className="px-4 py-2 text-text-secondary">
                      {f.sourceOrgName ?? f.sourceOrgId}
                      {!f.sourceOrgExists && (
                        <span className="ml-1.5 text-xs text-text-tertiary">
                          (deleted)
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2 text-text-secondary">
                      {formatDateTime(f.createdAt)}
                    </td>
                    <td className="px-4 py-2">
                      <div className="flex items-center justify-end gap-2">
                        {!f.platformOwned && (
                          <button
                            type="button"
                            onClick={() => promote.mutate(f.id)}
                            disabled={promote.isPending}
                            className="inline-flex min-h-[2.75rem] items-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-xs text-text-secondary hover:text-accent-text disabled:opacity-50 sm:min-h-0"
                          >
                            <ShieldCheck className="h-3.5 w-3.5" /> Secure
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => demote.mutate(f.id)}
                          disabled={demote.isPending}
                          className="inline-flex min-h-[2.75rem] items-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-xs text-text-secondary hover:text-status-error disabled:opacity-50 sm:min-h-0"
                        >
                          <Trash2 className="h-3.5 w-3.5" /> Demote
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {demote.isError && (
          <p className="text-sm text-status-error" role="alert">
            {formatErrorMessage(demote.error)}
          </p>
        )}
      </section>
    </div>
  );
}
