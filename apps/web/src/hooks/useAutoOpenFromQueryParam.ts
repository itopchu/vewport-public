'use client';

import { useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';

/**
 * Reads a boolean-flag query param (`?<param>=1`) once and calls `onOpen()`,
 * then strips the param via `router.replace` so a refresh or back-navigation
 * never reopens the dialog unbidden.
 *
 * Purpose-built for the command palette's "New playlist" / "New design" /
 * "Upload media" / "Pair screen" actions: each of those pages already owns a
 * local-state create dialog (`createOpen`, `dialogOpen`, `showDropzone`,
 * `addOpen`) opened today only by an in-page button click. This hook lets
 * the palette land the user on the right page WITH that exact dialog open —
 * reusing the page's real creation flow — without the palette needing to
 * know anything about each page's internal state shape.
 */
export function useAutoOpenFromQueryParam(
  param: string,
  pathname: string,
  onOpen: () => void,
): void {
  const searchParams = useSearchParams();
  const router = useRouter();

  useEffect(() => {
    if (searchParams?.get(param) !== '1') return;
    onOpen();
    router.replace(pathname);
    // `onOpen` is a useState setter (stable identity) at every call site;
    // re-running only when the param itself changes is what we want.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, param, pathname]);
}
