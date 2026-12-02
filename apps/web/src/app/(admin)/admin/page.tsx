'use client';

import * as Tabs from '@radix-ui/react-tabs';
import { useTranslations } from 'next-intl';
import { PageHeader } from '@/components/shared/PageHeader';
import { cn } from '@/lib/utils';
import { SettingsTab } from './tabs/SettingsTab';
import { AdminsTab } from './tabs/AdminsTab';
import { AuditLogTab } from './tabs/AuditLogTab';
import { GrowthTab } from './tabs/GrowthTab';
import { FontsTab } from './tabs/FontsTab';
import { OrgsTab } from './tabs/OrgsTab';
import { UsersTab } from './tabs/UsersTab';
import {
  CompositionsTab,
  DesignsTab,
  VideoWallsTab,
  MediaTab,
  PlaylistsTab,
  RecordingsTab,
  ScreensTab,
} from './tabs/ContentTabs';

/**
 * Owner admin console. Tab 1 is the existing runtime-tunable settings
 * (plan limits, retention). Tabs 2–6 are read-only Phase 5 cross-org content
 * listings — see
 * docs/handoffs/per-client-ownership/phase-5-super-admin-owner-panel.md.
 *
 * Access is enforced two ways: the `(admin)` layout gate requires an admin
 * session (and TOTP), and every backing endpoint is gated server-side by the
 * admin JWT guard. There is no longer a tenant-`SystemRole` check here — the
 * console runs on the separate admin identity.
 */
export default function AdminPage(): JSX.Element {
  const t = useTranslations('admin');

  return (
    <div>
      <PageHeader title={t('header.title')} description={t('header.description')} />

      <Tabs.Root defaultValue="settings" className="w-full">
        <Tabs.List
          className="mb-6 inline-flex flex-wrap gap-1 rounded-md border border-border bg-bg-tertiary p-1"
          aria-label={t('tabs.ariaLabel')}
        >
          <TabTrigger value="settings">{t('tabs.settings.label')}</TabTrigger>
          <TabTrigger value="media">{t('tabs.media.label')}</TabTrigger>
          <TabTrigger value="layouts">{t('tabs.layouts.label')}</TabTrigger>
          <TabTrigger value="designs">{t('tabs.designs.label')}</TabTrigger>
          {/* English-only staff sections — no i18n catalog entry, like the
              Users / Admins / Growth tabs below. */}
          <TabTrigger value="compositions">Compositions</TabTrigger>
          <TabTrigger value="playlists">{t('tabs.playlists.label')}</TabTrigger>
          <TabTrigger value="screens">{t('tabs.screens.label')}</TabTrigger>
          <TabTrigger value="recordings">Recordings</TabTrigger>
          <TabTrigger value="orgs">{t('tabs.orgs.label')}</TabTrigger>
          <TabTrigger value="audit-log">{t('tabs.auditLog.label')}</TabTrigger>
          {/* Internal staff-only tools — English-only labels, intentionally
              not run through the dashboard i18n catalog (the console is
              English; see the Growth tab precedent). */}
          <TabTrigger value="users">Users</TabTrigger>
          <TabTrigger value="admins">Admins</TabTrigger>
          <TabTrigger value="growth">Growth</TabTrigger>
          <TabTrigger value="fonts">Fonts</TabTrigger>
        </Tabs.List>

        <Tabs.Content value="settings">
          <SettingsTab />
        </Tabs.Content>
        <Tabs.Content value="media">
          <MediaTab />
        </Tabs.Content>
        <Tabs.Content value="layouts">
          <VideoWallsTab />
        </Tabs.Content>
        <Tabs.Content value="designs">
          <DesignsTab />
        </Tabs.Content>
        <Tabs.Content value="compositions">
          <CompositionsTab />
        </Tabs.Content>
        <Tabs.Content value="playlists">
          <PlaylistsTab />
        </Tabs.Content>
        <Tabs.Content value="screens">
          <ScreensTab />
        </Tabs.Content>
        <Tabs.Content value="recordings">
          <RecordingsTab />
        </Tabs.Content>
        <Tabs.Content value="orgs">
          <OrgsTab />
        </Tabs.Content>
        <Tabs.Content value="audit-log">
          <AuditLogTab />
        </Tabs.Content>
        <Tabs.Content value="users">
          <UsersTab />
        </Tabs.Content>
        <Tabs.Content value="admins">
          <AdminsTab />
        </Tabs.Content>
        <Tabs.Content value="growth">
          <GrowthTab />
        </Tabs.Content>
        <Tabs.Content value="fonts">
          <FontsTab />
        </Tabs.Content>
      </Tabs.Root>
    </div>
  );
}

function TabTrigger({
  value,
  children,
}: {
  value: string;
  children: React.ReactNode;
}): JSX.Element {
  return (
    <Tabs.Trigger
      value={value}
      data-testid={`admin-tab-${value}`}
      className={cn(
        'rounded-sm px-3 py-1.5 text-sm font-medium text-text-secondary transition-colors',
        'hover:text-text-primary',
        'data-[state=active]:bg-bg-secondary data-[state=active]:text-text-primary data-[state=active]:shadow-sm',
      )}
    >
      {children}
    </Tabs.Trigger>
  );
}
