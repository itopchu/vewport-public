import Link from 'next/link';
import { Panel } from '@/components/v3/Panel';
import { DotItem } from '@/components/v3/DotItem';
import { Eyebrow } from '@/components/v3/Eyebrow';
import { buttonVariants } from '@/components/v3/button-variants';
import { siteConfig } from '@/lib/site-config';

/**
 * The early-access offer — the focal emphasis `Panel` (the single
 * gradient-hairline border on the page) that leads the body. An honest,
 * verbatim statement of the "first ten reference customers / 50% off the first
 * year" program, with its perks as shared `DotItem` rows and the two CTAs from
 * `buttonVariants` (mailto primary + start-free secondary). No icon — the
 * eyebrow + heading carry it. Copy is preserved exactly from the original route.
 */
export function EarlyAccessPanel({ mailto }: { mailto: string }): JSX.Element {
  return (
    <Panel emphasis className="p-5 sm:p-9">
      <Eyebrow label="Early-access program" />
      <h2 className="t-h2 mt-3 text-ink-1">Early-access program</h2>
      <p className="mt-3 max-w-[44rem] text-sm text-ink-2 sm:text-base">
        We&rsquo;re onboarding the first wave of customers by hand. The first ten
        teams that ship a public case study with us get the offer below — locked
        in for the duration of the agreement.
      </p>

      <ul className="mt-6 flex flex-col gap-3 text-sm text-ink-1">
        <DotItem>
          <strong>50% off your first 12 months</strong> on any plan.
        </DotItem>
        <DotItem>
          Direct Slack or Teams channel with the engineering team — your feature
          requests land in a real backlog.
        </DotItem>
        <DotItem>
          Hands-on onboarding from the team that built the platform — no
          support-tier roulette.
        </DotItem>
        <DotItem>
          A short, on-the-record case study (with your approval) after 90 days of
          running.
        </DotItem>
      </ul>

      <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:items-center">
        <a href={mailto} className={buttonVariants({ variant: 'primary' })}>
          Be a reference customer
        </a>
        <Link
          href={siteConfig.links.register()}
          className={buttonVariants({ variant: 'secondary' })}
        >
          Or start free
        </Link>
      </div>
    </Panel>
  );
}
