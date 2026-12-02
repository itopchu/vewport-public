'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useForm, type SubmitHandler } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { notify } from '@/lib/notify';
import { useTranslations } from 'next-intl';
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
import { useCreateVideoWall } from '@/hooks/useVideoWalls';
import { formatErrorMessage } from '@/lib/utils';

interface CreateVideoWallDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface FormValues {
  name: string;
}

const DEFAULT_VALUES: FormValues = { name: '' };

/**
 * Create-layout dialog. A layout is an unbounded playground that
 * screens get placed onto — its physical extent is whatever screens it
 * ends up with — so creation only asks for a name. POSTs to
 * `/v1/video-walls`, then navigates into the new layout's detail route.
 */
export function CreateVideoWallDialog({
  open,
  onOpenChange,
}: CreateVideoWallDialogProps): JSX.Element {
  const router = useRouter();
  const t = useTranslations('videoWalls.create');
  const tCommon = useTranslations('common');
  const createVideoWallMutation = useCreateVideoWall();

  const [submitting, setSubmitting] = useState<boolean>(false);

  const formSchema = useMemo(
    () =>
      z.object({
        name: z
          .string()
          .trim()
          .min(1, t('errors.nameRequired'))
          .max(255, t('errors.nameMax')),
      }),
    [t],
  );

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<FormValues>({
    mode: 'onTouched',
    resolver: zodResolver(formSchema),
    defaultValues: DEFAULT_VALUES,
  });

  useEffect(() => {
    if (!open) {
      setSubmitting(false);
      reset(DEFAULT_VALUES);
    }
  }, [open, reset]);

  const onSubmit: SubmitHandler<FormValues> = async (values) => {
    setSubmitting(true);
    try {
      const created = await createVideoWallMutation.mutateAsync({
        name: values.name.trim(),
      });
      notify.success(t('toast.success', { name: created.name }));
      onOpenChange(false);
      router.push(`/video-walls/${created.id}`);
    } catch (error: unknown) {
      notify.error(t('toast.failure', { error: formatErrorMessage(error) }));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg" data-testid="create-video-wall-dialog">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
          <FormField
            label={t('fields.nameLabel')}
            required
            error={errors.name?.message}
          >
            {(field) => (
              <Input
                {...field}
                {...register('name')}
                placeholder={t('fields.namePlaceholder')}
                autoFocus
                data-testid="create-video-wall-name"
                error={Boolean(errors.name)}
              />
            )}
          </FormField>

          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              {tCommon('cancel')}
            </Button>
            <Button
              type="submit"
              disabled={submitting}
              data-testid="create-video-wall-submit"
            >
              {submitting ? t('submitting') : t('submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
