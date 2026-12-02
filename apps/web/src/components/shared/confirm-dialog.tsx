'use client';

import { useCallback, useRef, useState, type ReactElement } from 'react';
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

export interface ConfirmOptions {
  title: string;
  /** Body copy. Keep it one or two short sentences. */
  body?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Red, scale-down confirm button for irreversible actions. */
  destructive?: boolean;
}

interface ConfirmState extends ConfirmOptions {
  open: boolean;
}

/**
 * In-app replacement for `window.confirm`. The native dialog is
 * unstyled, blocks the event loop, and (as seen in the designer) can
 * fire at unexpected times. Usage:
 *
 *   const { confirm, confirmElement } = useConfirm();
 *   ...
 *   if (!(await confirm({ title: 'Delete X?', destructive: true }))) return;
 *   ...
 *   return (<>{confirmElement}{rest}</>);
 */
export function useConfirm(): {
  confirm: (opts: ConfirmOptions) => Promise<boolean>;
  confirmElement: ReactElement;
} {
  const tCommon = useTranslations('common');
  const [state, setState] = useState<ConfirmState>({
    open: false,
    title: '',
  });
  const resolverRef = useRef<((value: boolean) => void) | null>(null);

  const settle = useCallback((value: boolean): void => {
    const resolve = resolverRef.current;
    resolverRef.current = null;
    setState((s) => ({ ...s, open: false }));
    resolve?.(value);
  }, []);

  const confirm = useCallback(
    (opts: ConfirmOptions): Promise<boolean> => {
      // If a prior prompt is still open, resolve it as cancelled so we
      // never leak a pending promise.
      resolverRef.current?.(false);
      return new Promise<boolean>((resolve) => {
        resolverRef.current = resolve;
        setState({ ...opts, open: true });
      });
    },
    [],
  );

  const confirmElement = (
    <Dialog
      open={state.open}
      onOpenChange={(open) => {
        if (!open) settle(false);
      }}
    >
      <DialogContent className="max-w-md" data-testid="confirm-dialog">
        <DialogHeader>
          <DialogTitle>{state.title}</DialogTitle>
          {state.body ? (
            <DialogDescription>{state.body}</DialogDescription>
          ) : null}
        </DialogHeader>
        <DialogFooter>
          <Button
            type="button"
            variant="secondary"
            onClick={() => settle(false)}
            data-testid="confirm-cancel"
          >
            {state.cancelLabel ?? tCommon('cancel')}
          </Button>
          <Button
            type="button"
            variant={state.destructive ? 'danger' : 'primary'}
            onClick={() => settle(true)}
            data-testid="confirm-accept"
            autoFocus
          >
            {state.confirmLabel ?? tCommon('confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  return { confirm, confirmElement };
}
