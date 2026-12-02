'use client';

import { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { notify } from '@/lib/notify';
import { ShieldCheck } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { changePassword } from '@/lib/users-api';
import { ApiError } from '@/lib/api-client';
import { isPasswordReusedError } from '@/lib/password-errors';
import { useErrorMessage } from '@/hooks/useErrorMessage';
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from '@/components/shared/card';
import { FormField } from '@/components/shared/form-field';
import { Input } from '@/components/shared/input';
import { PasswordInput } from '@/components/shared/PasswordInput';
import { PasswordStrengthChecklist } from '@/components/shared/PasswordStrengthChecklist';
import { Button } from '@/components/shared/button';
import { LoadingSpinner } from '@/components/shared/loading-spinner';

interface FormValues {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}

export function SecuritySettingsCard(): JSX.Element {
  const t = useTranslations('settings.security');
  const tErr = useTranslations('settings.security.errors');
  const tToast = useTranslations('settings.security.toasts');
  // The password-reuse rejection is shared copy across all four password-set
  // screens, so it lives in `auth.shared` rather than being duplicated here.
  const tShared = useTranslations('auth.shared');
  const getErrorMessage = useErrorMessage();

  const [showNew, setShowNew] = useState(false);

  const schema = useMemo(
    () =>
      z
        .object({
          currentPassword: z.string().min(1, tErr('currentRequired')),
          newPassword: z
            .string()
            .min(8, tErr('tooShort'))
            .max(128, tErr('tooLong'))
            .regex(/[A-Za-z]/, tErr('needsLetter'))
            .regex(/[0-9]/, tErr('needsNumber')),
          confirmPassword: z.string().min(1, tErr('confirmRequired')),
        })
        .refine((data) => data.newPassword === data.confirmPassword, {
          message: tErr('mismatch'),
          path: ['confirmPassword'],
        })
        .refine((data) => data.currentPassword !== data.newPassword, {
          message: tErr('sameAsCurrent'),
          path: ['newPassword'],
        }),
    [tErr],
  );

  const {
    register,
    handleSubmit,
    reset,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    mode: 'onTouched',
    resolver: zodResolver(schema),
    defaultValues: {
      currentPassword: '',
      newPassword: '',
      confirmPassword: '',
    },
  });
  const newPasswordValue = watch('newPassword');

  const onSubmit = handleSubmit(async (values) => {
    try {
      await changePassword({
        currentPassword: values.currentPassword,
        newPassword: values.newPassword,
      });
      reset();
      notify.success(tToast('changed'));
    } catch (error: unknown) {
      const message = isPasswordReusedError(error)
        ? tShared('passwordReused')
        : error instanceof ApiError
          ? error.message
          : getErrorMessage(error);
      notify.error(tToast('changeFailed', { message }));
    }
  });

  return (
    <Card data-testid="settings-security-card">
      <CardHeader>
        <div className="flex items-center gap-3">
          <ShieldCheck className="h-6 w-6 text-accent-primary" />
          <div className="min-w-0">
            <CardTitle>{t('title')}</CardTitle>
            <CardDescription>{t('description')}</CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <FormField label={t('current.label')} error={errors.currentPassword?.message} required>
            {(fieldProps) => (
              <PasswordInput
                {...fieldProps}
                autoComplete="current-password"
                placeholder={t('current.placeholder')}
                showLabel={t('toggleShow')}
                hideLabel={t('toggleHide')}
                error={Boolean(errors.currentPassword)}
                data-testid="security-current-password-input"
                {...register('currentPassword')}
              />
            )}
          </FormField>

          <FormField
            label={t('new.label')}
            hint={t('new.hint')}
            error={errors.newPassword?.message}
            required
          >
            {(fieldProps) => (
              <PasswordInput
                {...fieldProps}
                autoComplete="new-password"
                placeholder={t('new.placeholder')}
                showLabel={t('toggleShow')}
                hideLabel={t('toggleHide')}
                // Controlled: this toggle also reveals the confirm field below,
                // so the state has to stay on the form.
                visible={showNew}
                onVisibleChange={setShowNew}
                error={Boolean(errors.newPassword)}
                data-testid="security-new-password-input"
                {...register('newPassword')}
              />
            )}
          </FormField>
          <PasswordStrengthChecklist password={newPasswordValue} />

          <FormField label={t('confirm.label')} error={errors.confirmPassword?.message} required>
            {(fieldProps) => (
              <Input
                {...fieldProps}
                type={showNew ? 'text' : 'password'}
                autoComplete="new-password"
                placeholder={t('confirm.placeholder')}
                error={Boolean(errors.confirmPassword)}
                data-testid="security-confirm-password-input"
                {...register('confirmPassword')}
              />
            )}
          </FormField>

          <p className="text-xs text-text-tertiary">{t('signOutNotice')}</p>

          <div className="flex justify-end pt-1">
            <Button
              type="submit"
              variant="primary"
              size="md"
              disabled={isSubmitting}
              data-testid="security-change-password-button"
            >
              {isSubmitting ? (
                <>
                  <LoadingSpinner size={16} />
                  <span>{t('submitting')}</span>
                </>
              ) : (
                t('submit')
              )}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
