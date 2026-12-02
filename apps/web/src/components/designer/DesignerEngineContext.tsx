'use client';

import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import type { DesignEngine } from '@vewport/design-engine';

interface DesignerEngineContextValue {
  engine: DesignEngine | null;
  setEngine: (engine: DesignEngine | null) => void;
}

const DesignerEngineContext = createContext<DesignerEngineContextValue | null>(
  null,
);

interface DesignerEngineProviderProps {
  children: ReactNode;
}

export function DesignerEngineProvider({
  children,
}: DesignerEngineProviderProps): JSX.Element {
  const [engine, setEngine] = useState<DesignEngine | null>(null);
  const value = useMemo<DesignerEngineContextValue>(
    () => ({ engine, setEngine }),
    [engine],
  );
  return (
    <DesignerEngineContext.Provider value={value}>
      {children}
    </DesignerEngineContext.Provider>
  );
}

export function useDesignerEngineContext(): DesignerEngineContextValue {
  const ctx = useContext(DesignerEngineContext);
  if (!ctx) {
    throw new Error(
      'useDesignerEngineContext must be used inside <DesignerEngineProvider>',
    );
  }
  return ctx;
}

export function useDesignEngine(): DesignEngine | null {
  return useDesignerEngineContext().engine;
}
