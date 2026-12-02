import * as React from 'react';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';

/**
 * `renderHook` wrapper binding a hook under test to a specific QueryClient.
 *
 * Every hook spec in this folder needs the same provider, and the wrapper has
 * two non-obvious requirements that are easy to get wrong independently in
 * each file:
 *
 *   - `children` must be `createElement`'s THIRD argument, not a member of the
 *     props object (`react/no-children-prop`);
 *   - the returned component must be named and carry a `displayName`, or it
 *     reads to eslint as an anonymous component (`react/display-name`).
 *
 * Lives in `__tests__/` beside its five consumers — the vitest `include` glob
 * only collects `*.test.*` / `*.spec.*`, so this file is a helper, never a
 * suite.
 */
export function withClient(client: QueryClient) {
  const Wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client }, children);
  Wrapper.displayName = 'QueryClientTestWrapper';
  return Wrapper;
}
