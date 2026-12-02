'use client';

import { useEffect, useMemo, useState } from 'react';
import { Upload } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/shared/button';
import { Select } from '@/components/shared/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { listDesigns } from '@/lib/designs-api';
import { listScreens } from '@/lib/screens-api';
import { importSchedulesIcs, type ImportSchedulesResult } from '@/lib/schedules-api';

interface ImportIcsDialogProps {
  onClose: () => void;
  onImported: (result: ImportSchedulesResult) => void;
}

/**
 * Upload-a-file dialog for importing iCalendar (.ics) feeds. The server
 * doesn't know which Vewport screen + design each VEVENT should drive,
 * so every imported schedule inherits the operator's choice here.
 */
export function ImportIcsDialog({
  onClose,
  onImported,
}: ImportIcsDialogProps): JSX.Element {
  const t = useTranslations('schedules.import');
  const tCommon = useTranslations('common');
  const [file, setFile] = useState<File | null>(null);
  const [screens, setScreens] = useState<Array<{ id: string; name: string }>>([]);
  const [designs, setDesigns] = useState<Array<{ id: string; name: string }>>([]);
  const [screenId, setScreenId] = useState('');
  const [designId, setDesignId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([listScreens(), listDesigns({ pageSize: 100 })])
      .then(([scr, dsg]) => {
        if (cancelled) return;
        setScreens(scr);
        setDesigns(dsg.data);
        if (scr[0]) setScreenId(scr[0].id);
        if (dsg.data[0]) setDesignId(dsg.data[0].id);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return (): void => {
      cancelled = true;
    };
  }, []);

  const canSubmit = useMemo(
    () => !busy && file !== null && screenId !== '' && designId !== '',
    [busy, file, screenId, designId],
  );

  const submit = async (): Promise<void> => {
    if (!file || !screenId || !designId) {
      setError(t('errorPick'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await importSchedulesIcs(file, screenId, designId);
      onImported(result);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o && !busy) onClose();
      }}
    >
      <DialogContent
        className="max-w-md"
        data-testid="schedule-import-dialog"
      >
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>

        <label className="block text-sm font-medium text-text-secondary">
          {t('fileLabel')}
          <input
            type="file"
            accept=".ics,text/calendar"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            className="mt-1 block w-full text-sm text-text-primary file:mr-3 file:rounded-md file:border-0 file:bg-bg-tertiary file:px-3 file:py-1.5 file:text-sm file:text-text-primary hover:file:bg-bg-secondary"
            data-testid="schedule-import-file"
          />
        </label>

        <label className="mt-3 block text-sm font-medium text-text-secondary">
          {t('screenLabel')}
          <Select
            value={screenId}
            onChange={(e) => setScreenId(e.target.value)}
            disabled={!loaded || screens.length === 0}
            className="mt-1"
            data-testid="schedule-import-screen"
          >
            {screens.length === 0 ? (
              <option value="">{t('screenEmpty')}</option>
            ) : (
              screens.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))
            )}
          </Select>
        </label>

        <label className="mt-3 block text-sm font-medium text-text-secondary">
          {t('designLabel')}
          <Select
            value={designId}
            onChange={(e) => setDesignId(e.target.value)}
            disabled={!loaded || designs.length === 0}
            className="mt-1"
            data-testid="schedule-import-design"
          >
            {designs.length === 0 ? (
              <option value="">{t('designEmpty')}</option>
            ) : (
              designs.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))
            )}
          </Select>
        </label>

        {error && (
          <p
            className="text-sm text-status-error"
            data-testid="schedule-import-error"
          >
            {error}
          </p>
        )}

        <DialogFooter>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {tCommon('cancel')}
          </Button>
          <Button
            onClick={() => void submit()}
            disabled={!canSubmit}
            data-testid="schedule-import-submit"
            className="inline-flex items-center gap-2"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden />
            {busy ? t('submitting') : t('submit')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
