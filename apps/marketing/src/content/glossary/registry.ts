/**
 * Digital-signage glossary registry.
 *
 * A definition-first content cluster: each term is an answer-first paragraph an
 * AI engine can quote verbatim ("What is a video wall?"). Drives the `/glossary`
 * pillar page (`routes/glossary.tsx`), the `DefinedTermSet` + `FAQPage` JSON-LD,
 * and the in-page anchored sections.
 *
 * EVERY definition is a neutral, literally-true description of the term plus a
 * truthful note on how Vewport relates — no fabricated claims (the same
 * content↔structured-data parity rule the JSON-LD builders enforce).
 */

export interface GlossaryTerm {
  /** Stable anchor id + DefinedTerm @id fragment (kebab-case). */
  id: string;
  /** The term itself (visible heading + DefinedTerm name). */
  term: string;
  /** Answer-first definition (~30–60 words) — visible AND the FAQ/DefinedTerm text. */
  definition: string;
}

export const GLOSSARY_TERMS: ReadonlyArray<GlossaryTerm> = [
  {
    id: 'digital-signage',
    term: 'Digital signage',
    definition:
      'Digital signage is the use of internet-connected screens to show managed content — menus, promotions, wayfinding, or information — that a central system updates and schedules remotely, instead of printing or hard-coding each screen.',
  },
  {
    id: 'digital-signage-player',
    term: 'Digital signage player',
    definition:
      'A digital-signage player is the device or software that drives a screen: it fetches the assigned content and schedule and renders them on the display. Vewport’s player is browser-based, so any smart TV, mini-PC, Raspberry Pi, or tablet can be the player — no proprietary box and no per-device license.',
  },
  {
    id: 'video-wall',
    term: 'Video wall',
    definition:
      'A video wall is a grid of screens arranged to act as one larger canvas, with each panel showing a slice of a single composition and accounting for the bezels between panels. Vewport composes the layout and assigns each member screen its region.',
  },
  {
    id: 'digital-signage-cms',
    term: 'Digital signage CMS',
    definition:
      'A digital-signage CMS (content management system) is the web app where you design content, organize media, build playlists, and schedule what plays on which screens — the control plane behind the displays. Vewport is a browser-based signage CMS.',
  },
  {
    id: 'playlist',
    term: 'Playlist',
    definition:
      'A playlist is an ordered sequence of content with timing and transition rules that a screen plays through and loops. In Vewport a playlist sequences compositions; a schedule then decides when each playlist runs.',
  },
  {
    id: 'dayparting',
    term: 'Dayparting (scheduling)',
    definition:
      'Dayparting is scheduling different content by time of day or day of week — for example a breakfast menu until 11:00, then lunch — so a screen changes itself without anyone touching it. Vewport supports time-of-day, day-of-week, and recurring schedule rules.',
  },
  {
    id: 'proof-of-play',
    term: 'Proof of play',
    definition:
      'Proof of play is a log of what actually played on a screen and when, used to verify that scheduled or paid content ran. Vewport records per-asset play data and screen uptime, with CSV export.',
  },
  {
    id: 'hls-livestream',
    term: 'HLS livestream',
    definition:
      'HLS (HTTP Live Streaming) is a protocol that delivers live or long-form video to players in small chunks over standard HTTP. Vewport can play an HLS stream as a media source on a screen.',
  },
  {
    id: 'cloud-vs-on-prem',
    term: 'Cloud vs on-premises signage',
    definition:
      'Cloud digital signage is hosted by the vendor and managed over the internet; on-premises (self-hosted) runs the platform on your own servers for data-residency or air-gapped needs. Vewport is EU-hosted by default, with an Odoo self-host distribution when you need it.',
  },
  {
    id: 'open-source-vs-proprietary',
    term: 'Open-source vs proprietary players',
    definition:
      'Open-source signage players are free to modify but you self-host and maintain them; proprietary players are vendor-managed but can tie you to specific hardware or licenses. Vewport is a managed platform with a browser-based player and no per-device license.',
  },
];
