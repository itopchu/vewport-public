'use client';

import { createContext, useContext, type ReactNode } from 'react';

/**
 * Additive seam for the composition editor's library panel (designs + media).
 *
 * Value is the TARGET ORG ID the library should list content for when the
 * composition editor runs inside the platform-admin console, or `null` for the
 * normal tenant editor. The default context value is `null`, so a tenant editor
 * that never wraps itself in this provider behaves EXACTLY as before — the
 * library reads the tenant `activeOrgId`-scoped `listDesigns` / `listMedia`.
 *
 * Bound to the composition's TRUE owning org (`detail.organizationId`), NOT the
 * URL slug — mirroring the admin designer's media-picker fix — so a mismatched
 * slug can never surface another org's content for a cross-org pick.
 *
 * Context (rather than prop-drilling) keeps the change tiny: the library panel
 * lives a couple layers below the editor and the provider sits at the editor root.
 */
const AdminCompositionMediaSourceContext = createContext<string | null>(null);

export function AdminCompositionMediaSourceProvider({
  orgId,
  children,
}: {
  orgId: string | null;
  children: ReactNode;
}): JSX.Element {
  return (
    <AdminCompositionMediaSourceContext.Provider value={orgId}>
      {children}
    </AdminCompositionMediaSourceContext.Provider>
  );
}

/**
 * The admin content-source org id, or `null` when not in admin mode (the
 * default, including any editor that never mounts the provider). The library
 * switches to its admin source only when this is non-null.
 */
export function useAdminCompositionMediaOrgId(): string | null {
  return useContext(AdminCompositionMediaSourceContext);
}
