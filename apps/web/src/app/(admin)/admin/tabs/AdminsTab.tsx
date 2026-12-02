'use client';

import { useState } from 'react';
import { notify } from '@/lib/notify';
import { Loader2, ShieldCheck, ShieldOff } from 'lucide-react';
import type { AdminAccountSummary } from '@vewport/shared-types';
import {
  useAdminAccounts,
  useCreateAdminAccount,
  useSetAdminAccountActive,
} from '@/hooks/useAdmin';
import { formatErrorMessage } from '@/lib/utils';
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from '@/components/shared/card';
import { Input } from '@/components/shared/input';
import { Button } from '@/components/shared/button';
import { QueryError } from '@/components/shared/query-error';

/**
 * Platform-admin account management for the staff console. Lists every
 * `admin_users` row, creates new admin accounts, and enables/disables sign-in.
 * Backed by the admin-auth endpoints (`/admin/auth/accounts*`) through
 * {@link useAdminAccounts} / {@link useCreateAdminAccount} /
 * {@link useSetAdminAccountActive}. Internal tool — English-only copy.
 */
export function AdminsTab(): JSX.Element {
  const accountsQuery = useAdminAccounts();
  const createMut = useCreateAdminAccount();
  const setActiveMut = useSetAdminAccountActive();

  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const accounts = accountsQuery.data ?? null;

  const canCreate =
    email.trim().length > 0 &&
    displayName.trim().length > 0 &&
    password.length >= 8 &&
    !createMut.isPending;

  async function create(): Promise<void> {
    try {
      const created = await createMut.mutateAsync({
        email: email.trim(),
        displayName: displayName.trim(),
        password,
      });
      setEmail('');
      setDisplayName('');
      setPassword('');
      notify.success(`Created admin ${created.email}`);
    } catch (e) {
      notify.error(formatErrorMessage(e));
    }
  }

  async function toggleActive(account: AdminAccountSummary): Promise<void> {
    setBusyId(account.id);
    try {
      await setActiveMut.mutateAsync({ id: account.id, active: !account.isActive });
      notify.success(
        account.isActive
          ? `Disabled ${account.email}`
          : `Enabled ${account.email}`,
      );
    } catch (e) {
      notify.error(formatErrorMessage(e));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <Card data-testid="admin-accounts-create">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-success" aria-hidden />
            Add platform admin
          </CardTitle>
          <CardDescription>
            Create a new staff account. They sign in at this console and must
            enroll two-factor on first login. Password must be at least 8
            characters.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-text-secondary">Email</span>
              <Input
                type="email"
                autoComplete="off"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="fixture-account-12@example.invalid"
                data-testid="admin-account-email"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-text-secondary">Display name</span>
              <Input
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Jane Doe"
                data-testid="admin-account-name"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-text-secondary">Temporary password</span>
              <Input
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="At least 8 characters"
                data-testid="admin-account-password"
              />
            </label>
          </div>
          <div className="mt-4">
            <Button
              variant="primary"
              size="md"
              onClick={create}
              disabled={!canCreate}
              data-testid="admin-account-create"
            >
              {createMut.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : null}
              <span>Create admin</span>
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card data-testid="admin-accounts-list">
        <CardHeader>
          <CardTitle>Platform admins</CardTitle>
          <CardDescription>
            Disable an account to block sign-in without deleting it.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {accountsQuery.isError ? (
            <QueryError
              testId="admin-accounts-error"
              message="Couldn't load admin accounts."
              error={accountsQuery.error}
              onRetry={accountsQuery.refetch}
            />
          ) : !accounts ? (
            <div className="flex items-center gap-2 text-sm text-text-secondary">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading…
            </div>
          ) : accounts.length === 0 ? (
            <p className="text-sm text-text-secondary">No admin accounts yet.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-border">
              {accounts.map((account) => (
                <li
                  key={account.id}
                  className="flex items-center justify-between gap-3 py-2"
                  data-testid={`admin-account-${account.email}`}
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm text-text-primary">
                      {account.displayName}{' '}
                      <span className="text-text-secondary">({account.email})</span>
                    </p>
                    <p className="flex items-center gap-2 text-xs text-text-secondary">
                      <span
                        className={
                          account.isActive ? 'text-success' : 'text-text-tertiary'
                        }
                      >
                        {account.isActive ? 'Active' : 'Disabled'}
                      </span>
                      <span aria-hidden>·</span>
                      <span>
                        {account.totpEnabled ? '2FA on' : '2FA not set'}
                      </span>
                    </p>
                  </div>
                  <Button
                    variant={account.isActive ? 'danger' : 'secondary'}
                    size="sm"
                    onClick={() => toggleActive(account)}
                    disabled={busyId === account.id}
                    data-testid={`admin-account-toggle-${account.email}`}
                  >
                    {busyId === account.id ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : account.isActive ? (
                      <ShieldOff className="h-4 w-4" aria-hidden />
                    ) : (
                      <ShieldCheck className="h-4 w-4" aria-hidden />
                    )}
                    <span>{account.isActive ? 'Disable' : 'Enable'}</span>
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
