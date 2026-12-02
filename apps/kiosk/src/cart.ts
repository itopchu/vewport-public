import { useCallback, useMemo, useState } from 'react';
import type { KioskCatalogItem } from '@vewport/shared-types';

export interface CartLine {
  item: KioskCatalogItem;
  quantity: number;
}

export interface Cart {
  lines: CartLine[];
  count: number;
  subtotalMinor: number;
  add: (item: KioskCatalogItem) => void;
  setQty: (itemId: string, quantity: number) => void;
  remove: (itemId: string) => void;
  clear: () => void;
  /** Order line items for the `order:submit` bridge event (server re-prices). */
  toOrderItems: () => Array<{ catalogItemId: string; quantity: number }>;
}

/** In-session cart state for the quick-serve flow. Resets per customer. */
export function useCart(): Cart {
  const [byId, setById] = useState<Record<string, CartLine>>({});

  const add = useCallback((item: KioskCatalogItem): void => {
    if (item.soldOut) return;
    setById((prev) => {
      const existing = prev[item.id];
      return {
        ...prev,
        [item.id]: { item, quantity: (existing?.quantity ?? 0) + 1 },
      };
    });
  }, []);

  const setQty = useCallback((itemId: string, quantity: number): void => {
    setById((prev) => {
      const existing = prev[itemId];
      if (!existing) return prev;
      if (quantity <= 0) {
        const next = { ...prev };
        delete next[itemId];
        return next;
      }
      return { ...prev, [itemId]: { ...existing, quantity } };
    });
  }, []);

  const remove = useCallback((itemId: string): void => {
    setById((prev) => {
      const next = { ...prev };
      delete next[itemId];
      return next;
    });
  }, []);

  const clear = useCallback((): void => setById({}), []);

  const lines = useMemo(
    () => Object.values(byId).sort((a, b) => a.item.name.localeCompare(b.item.name)),
    [byId],
  );
  const count = useMemo(
    () => lines.reduce((n, l) => n + l.quantity, 0),
    [lines],
  );
  const subtotalMinor = useMemo(
    () => lines.reduce((sum, l) => sum + l.item.priceMinor * l.quantity, 0),
    [lines],
  );
  const toOrderItems = useCallback(
    () => lines.map((l) => ({ catalogItemId: l.item.id, quantity: l.quantity })),
    [lines],
  );

  return { lines, count, subtotalMinor, add, setQty, remove, clear, toOrderItems };
}
