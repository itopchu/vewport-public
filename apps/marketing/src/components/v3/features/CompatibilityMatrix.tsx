import { getMessages, type Locale } from '@/lib/i18n';
import { SectionHead } from '@/components/v3/SectionHead';
import { Panel } from '@/components/v3/Panel';
import { SupportMark } from '@/components/v3/SupportMark';

/**
 * "Will my screen work?" — renders the concrete commercial-display platforms
 * (Samsung Tizen/SSSP, LG webOS, Android SoC, ChromeOS/Chromecast, HTML5) that
 * run the browser-based player, plus the HDMI-only fallback, as a clean
 * docs-style spec table — plain OS name + the support note, with a functional
 * check ✓ marking each row that runs Vewport directly. The fallback row carries
 * an em-dash (—) instead, since a bare HDMI panel needs a small browser device
 * first. Copy is verbatim from `home.compatibility`. No marketing cards, no
 * decorative icons — it reads like documentation.
 */
export function CompatibilityMatrix({ locale }: { locale: Locale }): JSX.Element {
  const t = getMessages(locale).home.compatibility;

  return (
    <section
      id="supported-displays"
      aria-label={t.eyebrow}
      className="section-seam bg-bg-base"
    >
      <div className="mx-auto max-w-screen px-4 py-12 sm:px-6 sm:py-16 lg:px-8 lg:py-24">
        <SectionHead
          eyebrow={t.eyebrow}
          title={t.heading}
          lead={t.subheading}
        />

        <Panel className="mt-8 p-0 lg:mt-16">
          <div className="flex items-center gap-2 border-b border-line px-4 py-3.5 sm:px-6">
            <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-accent-bright" />
            <p className="t-label text-ink-2">{t.worksLabel}</p>
          </div>

          <ul className="divide-y divide-line">
            {t.works.map((item) => (
              <li
                key={item.title}
                className="flex items-start gap-4 px-4 py-3.5 transition-colors hover:bg-bg-elevated sm:px-6 sm:py-4"
              >
                <SupportMark
                  included
                  includedLabel="Runs Vewport"
                  excludedLabel="Needs a browser device first"
                  className="mt-0.5 h-4 w-4 shrink-0"
                />
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-ink-1">{item.title}</p>
                  <p className="mt-1 text-sm leading-relaxed text-ink-3">{item.copy}</p>
                </div>
              </li>
            ))}

            <li className="flex items-start gap-4 px-4 py-3.5 transition-colors hover:bg-bg-elevated sm:px-6 sm:py-4">
              <SupportMark
                included={false}
                includedLabel="Runs Vewport"
                excludedLabel="Needs a browser device first"
                className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center"
              />
              <div className="min-w-0">
                <p className="text-sm font-semibold text-ink-1">{t.fallbackLabel}</p>
                <p className="mt-1 text-sm leading-relaxed text-ink-3">{t.fallbackCopy}</p>
              </div>
            </li>
          </ul>

          <p className="border-t border-line px-4 py-3.5 text-sm text-ink-3 sm:px-6">
            {t.note}
          </p>
        </Panel>
      </div>
    </section>
  );
}
