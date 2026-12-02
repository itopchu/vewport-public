/**
 * Team surface mock — the member roster with initials avatars, name, and a role
 * pill. Re-skinned clean: hairline `border-line` frame, `bg-bg-elevated` body,
 * tnum on the member count. Avatar initials are functional/conventional (not a
 * decorative icon). The Owner pill uses the accent fill; other roles stay
 * neutral.
 */
import { PreviewSurface } from '@/components/v3/features/previews/PreviewSurface';

export function TeamPreview(): JSX.Element {
  const members = [
    { name: 'Ada Lovelace', role: 'Owner', email: 'ada@acme.com' },
    { name: 'Linus Torvalds', role: 'Admin', email: 'linus@acme.com' },
    { name: 'Grace Hopper', role: 'Editor', email: 'grace@acme.com' },
    { name: 'Margaret Hamilton', role: 'Editor', email: 'margaret@acme.com' },
    { name: 'Tim Berners-Lee', role: 'Viewer', email: 'tim@acme.com' },
  ] as const;

  return (
    <PreviewSurface title="Team" meta="5 members · unlimited">
      <ul className="mt-4 divide-y divide-line">
        {members.map((member) => (
          <li key={member.email} className="flex items-center gap-2.5 py-2.5">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent-soft text-xs font-semibold text-accent-fg">
              {member.name
                .split(' ')
                .map((part) => part[0])
                .slice(0, 2)
                .join('')}
            </span>
            <span className="min-w-0 flex-1 truncate text-sm text-ink-1">{member.name}</span>
            <span
              className={
                'shrink-0 rounded-full px-2 py-0.5 text-xs font-medium uppercase tracking-wide ' +
                (member.role === 'Owner' ? 'bg-accent text-white' : 'bg-bg-inset text-ink-3')
              }
            >
              {member.role}
            </span>
          </li>
        ))}
      </ul>
    </PreviewSurface>
  );
}
