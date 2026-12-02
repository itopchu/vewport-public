'use client';

import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import {
  forwardRef,
  type ComponentPropsWithoutRef,
  type ElementRef,
  type HTMLAttributes,
} from 'react';
import { cn } from '@/lib/utils';

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogPortal = DialogPrimitive.Portal;
export const DialogClose = DialogPrimitive.Close;

export const DialogOverlay = forwardRef<
  ElementRef<typeof DialogPrimitive.Overlay>,
  ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn(
      'fixed inset-0 z-modal bg-black/70 backdrop-blur-sm animate-fade-in',
      className,
    )}
    {...props}
  />
));
DialogOverlay.displayName = 'DialogOverlay';

interface DialogContentProps
  extends ComponentPropsWithoutRef<typeof DialogPrimitive.Content> {
  hideCloseButton?: boolean;
  /**
   * `sheet` docks the dialog to the bottom of the viewport on phones and
   * reverts to the centred dialog at `sm`+ (MOBILE.md §6). Use it for
   * pickers and filter panels — anything the user reaches with a thumb.
   */
  variant?: 'dialog' | 'sheet';
  /**
   * Extra classes for the backdrop. Needed only when a dialog has to sit at a
   * non-default stacking level — pass the SAME named layer here that you pass
   * to `className`, or the backdrop paints underneath its own panel. Take the
   * layer off the overlay ladder (tailwind.config.ts `theme.extend.zIndex`),
   * never a hand-picked number.
   */
  overlayClassName?: string;
}

/** Centred on every breakpoint — the historic default. */
const DIALOG_SURFACE =
  'left-[50%] top-[50%] w-[calc(100%-1.5rem)] max-w-lg max-h-[calc(100vh-2rem)] translate-x-[-50%] translate-y-[-50%] rounded-lg border p-4 animate-scale-in sm:p-6';

/**
 * Bottom-docked below `sm`, centred dialog from `sm` up. `pb-[…safe-area…]`
 * keeps the last control clear of the home indicator (§7).
 */
const SHEET_SURFACE = [
  'inset-x-0 bottom-0 top-auto max-h-[85vh] w-full rounded-t-2xl border-x-0 border-b-0 border-t p-4',
  'pb-[calc(1rem+env(safe-area-inset-bottom))] animate-slide-up',
  'sm:inset-x-auto sm:bottom-auto sm:left-[50%] sm:top-[50%] sm:w-[calc(100%-1.5rem)] sm:max-w-lg',
  'sm:max-h-[calc(100vh-2rem)] sm:translate-x-[-50%] sm:translate-y-[-50%]',
  'sm:rounded-lg sm:border sm:p-6 sm:pb-6 sm:animate-scale-in',
].join(' ');

export const DialogContent = forwardRef<
  ElementRef<typeof DialogPrimitive.Content>,
  DialogContentProps
>((
  {
    className,
    children,
    hideCloseButton = false,
    variant = 'dialog',
    overlayClassName,
    ...props
  },
  ref,
) => (
  <DialogPortal>
    <DialogOverlay className={overlayClassName} />
    <DialogPrimitive.Content
      ref={ref}
      className={cn(
        'fixed z-modal grid grid-cols-1 gap-4 overflow-y-auto overflow-x-hidden border-border bg-bg-secondary shadow-lg [&>*]:min-w-0',
        variant === 'sheet' ? SHEET_SURFACE : DIALOG_SURFACE,
        className,
      )}
      {...props}
    >
      {children}
      {!hideCloseButton && (
        <DialogPrimitive.Close
          className="absolute right-4 top-4 rounded-sm text-text-secondary opacity-70 outline-none transition-opacity hover:opacity-100 focus-visible:ring-2 focus-visible:ring-accent-primary disabled:pointer-events-none"
          aria-label="Close"
        >
          <X className="h-4 w-4" />
        </DialogPrimitive.Close>
      )}
    </DialogPrimitive.Content>
  </DialogPortal>
));
DialogContent.displayName = 'DialogContent';

export const DialogHeader = ({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn('flex flex-col space-y-1.5 text-left', className)}
    {...props}
  />
);
DialogHeader.displayName = 'DialogHeader';

export const DialogFooter = ({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      'flex flex-col-reverse gap-2 sm:flex-row sm:justify-end sm:gap-2',
      className,
    )}
    {...props}
  />
);
DialogFooter.displayName = 'DialogFooter';

export const DialogTitle = forwardRef<
  ElementRef<typeof DialogPrimitive.Title>,
  ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn(
      'font-display text-lg font-semibold text-text-primary',
      className,
    )}
    {...props}
  />
));
DialogTitle.displayName = 'DialogTitle';

export const DialogDescription = forwardRef<
  ElementRef<typeof DialogPrimitive.Description>,
  ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cn('text-sm text-text-secondary', className)}
    {...props}
  />
));
DialogDescription.displayName = 'DialogDescription';
