'use client';

import { createContext, useContext, type ReactNode } from 'react';

/**
 * Additive seam for the designer's media picker.
 *
 * Value is the TARGET ORG ID the picker should list media for when the
 * designer runs inside the platform-admin console, or `null` for the normal
 * tenant designer. The default context value is `null`, so a tenant designer
 * that never wraps itself in this provider behaves EXACTLY as before — the
 * picker reads the tenant `activeOrgId` and hits the tenant media list.
 *
 * Using context (rather than prop-drilling) keeps the change tiny: the picker
 * lives several layers below the shell (RightPanel → Image/VideoProperties
 * Section → MediaPickerDialog), and threading a prop through every layer would
 * touch many files. The provider sits at the shell root.
 */
const AdminMediaSourceContext = createContext<string | null>(null);

export function AdminMediaSourceProvider({
  orgId,
  children,
}: {
  orgId: string | null;
  children: ReactNode;
}): JSX.Element {
  return (
    <AdminMediaSourceContext.Provider value={orgId}>
      {children}
    </AdminMediaSourceContext.Provider>
  );
}

/**
 * The admin media-source org id, or `null` when not in admin mode (the default,
 * including any designer that never mounts the provider). The picker switches
 * to its admin source only when this is non-null.
 */
export function useAdminMediaOrgId(): string | null {
  return useContext(AdminMediaSourceContext);
}
