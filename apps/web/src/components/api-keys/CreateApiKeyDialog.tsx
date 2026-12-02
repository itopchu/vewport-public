'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { useForm, type SubmitHandler } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { notify } from '@/lib/notify';
import { AlertTriangle, Check, Copy, KeyRound } from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  API_KEY_SCOPES,
  type ApiKeyScope,
  type CreateApiKeyResponse,
} from '@vewport/shared-types';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { Button } from '@/components/shared/button';
import { Input } from '@/components/shared/input';
import { FormField } from '@/components/shared/form-field';
import { LoadingSpinner } from '@/components/shared/loading-spinner';
import { CheckboxField } from '@/components/shared/checkbox';
import { createApiKey } from '@/lib/api-keys-api';
import { useApiKeysStore } from '@/stores/apiKeysStore';
import { formatErrorMessage, cn } from '@/lib/utils';

interface CreateApiKeyDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface FormValues {
  name: string;
}

type Step = 'form' | 'reveal';

export function CreateApiKeyDialog({
  open,
  onOpenChange,
}: CreateApiKeyDialogProps): JSX.Element {
  const tCreate = useTranslations('settings.apiKeys.createDialog');
  const tCreateVal = useTranslations('settings.apiKeys.createDialog.validation');
  const tCreateToast = useTranslations('settings.apiKeys.createDialog.toasts');
  const tReveal = useTranslations('settings.apiKeys.reveal');
  const tCommon = useTranslations('common');

  const [step, setStep] = useState<Step>('form');
  const [created, setCreated] = useState<CreateApiKeyResponse | null>(null);
  const [copied, setCopied] = useState<boolean>(false);
  // P3 — write/publish scopes to grant the key (empty = read-only). Managed
  // outside react-hook-form since it's a multi-checkbox array.
  const [scopes, setScopes] = useState<ApiKeyScope[]>([]);
  const upsertKey = useApiKeysStore((s) => s.upsertKey);

  const toggleScope = (scope: ApiKeyScope): void => {
    setScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope],
    );
  };

  const formSchema = useMemo(
    () =>
      z.object({
        name: z
          .string()
          .trim()
          .min(1, tCreateVal('nameRequired'))
          .max(128, tCreateVal('nameTooLong')),
      }),
    [tCreateVal],
  );

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    mode: 'onTouched',
    resolver: zodResolver(formSchema),
    defaultValues: { name: '' },
  });

  const onSubmit: SubmitHandler<FormValues> = async (values) => {
    try {
      const response = await createApiKey({ name: values.name, scopes });
      // Persist the redacted view (without the plaintext key) to the store
      // so the table re-renders immediately.
      upsertKey({
        id: response.id,
        organizationId: response.organizationId,
        name: response.name,
        prefix: response.prefix,
        scopes: response.scopes,
        lastUsedAt: response.lastUsedAt,
        revokedAt: response.revokedAt,
        createdAt: response.createdAt,
        createdByUserId: response.createdByUserId,
      });
      setCreated(response);
      setStep('reveal');
    } catch (error: unknown) {
      notify.error(tCreateToast('createFailed', { message: formatErrorMessage(error) }));
    }
  };

  const handleDialogChange = (next: boolean): void => {
    // Prevent closing mid-reveal — the user must explicitly acknowledge.
    if (!next && step === 'reveal' && created) {
      return;
    }
    if (!next) {
      reset();
      setCreated(null);
      setStep('form');
      setCopied(false);
      setScopes([]);
    }
    onOpenChange(next);
  };

  const handleCopy = async (): Promise<void> => {
    if (!created) return;
    try {
      if (!navigator.clipboard) {
        throw new Error('Clipboard API unavailable');
      }
      await navigator.clipboard.writeText(created.key);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
      notify.success(tCreateToast('copied'));
    } catch (error: unknown) {
      notify.error(tCreateToast('copyFailed', { message: formatErrorMessage(error) }));
    }
  };

  const handleAcknowledge = (): void => {
    reset();
    setCreated(null);
    setStep('form');
    setCopied(false);
    setScopes([]);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={handleDialogChange}>
      <DialogContent hideCloseButton={step === 'reveal'}>
        {step === 'form' ? (
          <form onSubmit={handleSubmit(onSubmit)}>
            <DialogHeader>
              <div className="flex items-center gap-2">
                <KeyRound className="h-5 w-5 text-accent-primary" />
                <DialogTitle>{tCreate('title')}</DialogTitle>
              </div>
              <DialogDescription>{tCreate('description')}</DialogDescription>
            </DialogHeader>

            <div className="my-4">
              <FormField
                label={tCreate('nameLabel')}
                required
                error={errors.name?.message}
                hint={tCreate('nameHint')}
              >
                {(props) => (
                  <Input
                    {...register('name')}
                    {...props}
                    placeholder={tCreate('namePlaceholder')}
                    maxLength={128}
                    autoFocus
                    disabled={isSubmitting}
                  />
                )}
              </FormField>

              {/* P3 — write/publish scopes for the agent API. Empty = read-only. */}
              <fieldset className="mt-4 space-y-2">
                <legend className="text-sm font-medium text-text-secondary">
                  {tCreate('scopesLabel')}
                </legend>
                <p className="text-xs text-text-tertiary">{tCreate('scopesHint')}</p>
                <div className="space-y-1.5">
                  {API_KEY_SCOPES.map((scope) => (
                    <CheckboxField
                      key={scope}
                      labelClassName="gap-2 text-sm text-text-primary"
                      checked={scopes.includes(scope)}
                      onChange={() => toggleScope(scope)}
                      disabled={isSubmitting}
                    >
                      <code className="font-mono text-xs">{scope}</code>
                    </CheckboxField>
                  ))}
                </div>
              </fieldset>
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="secondary"
                onClick={() => handleDialogChange(false)}
                disabled={isSubmitting}
              >
                {tCommon('cancel')}
              </Button>
              <Button type="submit" disabled={isSubmitting}>
                {isSubmitting && <LoadingSpinner size={16} className="mr-2" />}
                {tCreate('submit')}
              </Button>
            </DialogFooter>
          </form>
        ) : (
          created && (
            <div>
              <DialogHeader>
                <div className="flex items-center gap-2">
                  <KeyRound className="h-5 w-5 text-accent-primary" />
                  <DialogTitle>{tReveal('title')}</DialogTitle>
                </div>
                <DialogDescription>{tReveal('description')}</DialogDescription>
              </DialogHeader>

              <div className="my-4 space-y-3">
                <div className="flex items-center gap-2 rounded-md border border-status-warning/40 bg-status-warning/10 p-3 text-sm text-status-warning">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>{tReveal('warning')}</span>
                </div>

                <div className="flex items-stretch gap-2">
                  <code
                    className="flex-1 select-all overflow-x-auto rounded-md border border-border bg-bg-tertiary px-3 py-2 font-mono text-sm text-text-primary"
                    aria-label={tReveal('codeLabel')}
                  >
                    {created.key}
                  </code>
                  <button
                    type="button"
                    onClick={() => {
                      void handleCopy();
                    }}
                    className={cn(
                      'inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-border text-text-secondary transition-colors',
                      'hover:border-[color:var(--border-2)] hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary',
                    )}
                    aria-label={tReveal('copyAria')}
                  >
                    {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                  </button>
                </div>

                <p className="text-xs text-text-tertiary">
                  {tReveal.rich('prefixHint', {
                    prefix: created.prefix,
                    b: (chunks: ReactNode) => <span className="font-mono">{chunks}</span>,
                  })}
                </p>
              </div>

              <DialogFooter>
                <Button type="button" onClick={handleAcknowledge}>
                  {tReveal('acknowledge')}
                </Button>
              </DialogFooter>
            </div>
          )
        )}
      </DialogContent>
    </Dialog>
  );
}
