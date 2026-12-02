'use client';

import { useEffect, useState } from 'react';
import type { Design } from '@vewport/shared-types';
import { ApiError } from '@/lib/api-client';
import { getDesign } from '@/lib/designs-api';
import type { DesignerDataAdapter } from '@/components/designer/designer-data-adapter';
import { useDesignerStore } from '@/stores/designerStore';
import { useDesignsStore } from '@/stores/designsStore';

export interface UseDesignLoaderResult {
  design: Design | null;
  loading: boolean;
  error: string | null;
  notFound: boolean;
}

/**
 * Fetches a Design by id, seeds the designs store, and primes the designer
 * store with `designName` + `expectedVersion`. Resets `autoSaveStatus` to
 * `idle` so stale status from a previous design doesn't leak across routes.
 *
 * The CanvasMount consumer reads `design.canvasData` to hydrate the engine.
 *
 * `adapter` is an OPTIONAL data seam (additive). When omitted, the load uses
 * the tenant `getDesign(id)` EXACTLY as before (no behaviour change). When
 * provided (admin console), the load routes through `adapter.loadDesign(id)`.
 */
export function useDesignLoader(
  designId: string,
  adapter?: DesignerDataAdapter,
): UseDesignLoaderResult {
  const [design, setDesign] = useState<Design | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);

  const upsertDesign = useDesignsStore((s) => s.upsertDesign);
  const setDesignName = useDesignerStore((s) => s.setDesignName);
  const setExpectedVersion = useDesignerStore((s) => s.setExpectedVersion);
  const setAutoSaveStatus = useDesignerStore((s) => s.setAutoSaveStatus);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setNotFound(false);
    setDesign(null);
    setAutoSaveStatus({ kind: 'idle' });

    const load = adapter ? adapter.loadDesign(designId) : getDesign(designId);
    load
      .then((fetched) => {
        if (cancelled) return;
        setDesign(fetched);
        upsertDesign(fetched);
        setDesignName(fetched.name);
        setExpectedVersion(fetched.currentVersion);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 404) {
          setNotFound(true);
          setError('Design not found');
        } else {
          const msg = err instanceof Error ? err.message : 'Failed to load design';
          setError(msg);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [designId, adapter, upsertDesign, setDesignName, setExpectedVersion, setAutoSaveStatus]);

  return { design, loading, error, notFound };
}
