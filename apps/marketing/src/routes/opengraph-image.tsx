import { ImageResponse } from 'next/og';

/**
 * Default Open Graph + Twitter card image for the marketing site root.
 *
 * Re-exported by each `app/<locale>/opengraph-image.tsx` so every
 * locale serves the same brand card. Per-route OG images can be
 * added by dropping an `opengraph-image.tsx` into that route folder —
 * that takes precedence over this default.
 *
 * Runtime: Node.js. `runtime = 'edge'` historically interacted with
 * the Next 15 `<Html>` prerender crash (#55785). We've already
 * removed the dynamic `[locale]` root segment that triggered that
 * crash, but Node runtime stays the safe default: ~50ms cold-start
 * cost on the first OG request, and no chance of a regression there.
 */

export const sharedContentType = 'image/png';
export const sharedSize = { width: 1200, height: 630 };
export const sharedAlt = 'Vewport — Digital signage that runs itself.';

export async function sharedOpengraphImage(): Promise<ImageResponse> {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          padding: '80px',
          // Approximated equivalents of our oklch token chain — Satori (the
          // engine behind next/og's ImageResponse) does not parse oklch yet,
          // so we hard-code hex stops here. If the brand hue ever changes,
          // update both this gradient and the bg-hero-glow CSS in globals.css.
          background:
            'linear-gradient(135deg, #070a14 0%, #0f1a3a 55%, #1d3a86 100%)',
          color: 'white',
          fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
        }}
      >
        {/* Brand mark */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '20px' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: '72px',
              height: '72px',
              borderRadius: '18px',
              background: 'linear-gradient(180deg, #3b74f5 0%, #1c4bb4 100%)',
            }}
          >
            <svg width="46" height="46" viewBox="0 0 48 48">
              <path
                d="M14 17 24 33 34 17"
                fill="none"
                stroke="#ffffff"
                strokeWidth="6.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>
          <div style={{ fontSize: '36px', fontWeight: 600, letterSpacing: '-0.02em' }}>
            Vewport
          </div>
        </div>

        {/* Headline + tagline */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          <div
            style={{
              fontSize: '88px',
              fontWeight: 700,
              lineHeight: 1.05,
              letterSpacing: '-0.025em',
              maxWidth: '1000px',
            }}
          >
            Digital signage that runs itself.
          </div>
          <div
            style={{
              fontSize: '32px',
              opacity: 0.78,
              maxWidth: '900px',
            }}
          >
            Design, schedule, and operate signage from one workspace — on the open web.
          </div>
        </div>

        {/* Footer pill */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <div
            style={{
              fontSize: '22px',
              padding: '10px 18px',
              borderRadius: '999px',
              border: '1px solid rgba(38, 95, 224, 0.55)',
              background: 'rgba(38, 95, 224, 0.2)',
              color: 'white',
            }}
          >
            vewport.com
          </div>
          <div style={{ fontSize: '20px', opacity: 0.65 }}>Public beta · free up to 1 screen</div>
        </div>
      </div>
    ),
    { ...sharedSize },
  );
}
