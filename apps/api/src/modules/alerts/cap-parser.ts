import Parser from 'rss-parser';
import { AlertSeverity } from '@vewport/shared-types';
import { isPublicUrl } from '../widgets/util/is-public-url';
import { assertHostResolvesPublic } from '../../common/net/assert-host-resolves-public';

/**
 * P2c — CAP/IPAWS feed parsing (DARK by default; only reached when the poller
 * is configured). CAP alerts are published as ATOM/RSS feeds whose entries
 * carry namespaced `cap:*` fields (NWS / IPAWS public feeds follow this shape).
 *
 * Reuses the existing `rss-parser` dependency (same one the RSS widget uses) —
 * no new package — configured with the CAP custom fields. The result is mapped
 * to a normalized {@link CapAlert} the poller broadcasts.
 */

interface CapItem {
  guid?: string;
  id?: string;
  link?: string;
  title?: string;
  contentSnippet?: string;
  content?: string;
  isoDate?: string;
  capEvent?: string;
  capSeverity?: string;
  capUrgency?: string;
  capCertainty?: string;
  capAreaDesc?: string;
  capExpires?: string;
}

export interface CapAlert {
  /** Stable dedup key (entry guid / id / link / title). */
  id: string;
  /** Human-readable title for the takeover headline. */
  title: string;
  /** CAP event type (e.g. "Tornado Warning"), or null. */
  event: string | null;
  /** Mapped severity that styles the synthesized alert layout. */
  severity: AlertSeverity;
  /** Affected area description, or null. */
  areaDesc: string | null;
  /** Composed body text for the broadcast message. */
  message: string;
}

const capParser: Parser<Record<string, unknown>, CapItem> = new Parser<
  Record<string, unknown>,
  CapItem
>({
  timeout: 10000,
  customFields: {
    item: [
      ['cap:event', 'capEvent'],
      ['cap:severity', 'capSeverity'],
      ['cap:urgency', 'capUrgency'],
      ['cap:certainty', 'capCertainty'],
      ['cap:areaDesc', 'capAreaDesc'],
      ['cap:expires', 'capExpires'],
    ],
  },
});

/** Map a CAP `severity` string to an in-app {@link AlertSeverity}. */
export function mapCapSeverity(raw: string | undefined | null): AlertSeverity {
  const s = (raw ?? '').trim().toLowerCase();
  if (s === 'extreme' || s === 'severe') return AlertSeverity.CRITICAL;
  if (s === 'moderate') return AlertSeverity.WARNING;
  // minor / unknown / unset
  return AlertSeverity.INFO;
}

/** Build the normalized {@link CapAlert} list for a parsed-feed item array. */
export function mapCapItems(items: CapItem[]): CapAlert[] {
  const out: CapAlert[] = [];
  for (const it of items) {
    const id = it.guid ?? it.id ?? it.link ?? it.title;
    if (!id) continue;
    const title = (it.title ?? it.capEvent ?? 'Emergency alert').trim();
    const area = it.capAreaDesc ? it.capAreaDesc.trim() : null;
    const snippet = (it.contentSnippet ?? it.content ?? '').trim();
    const message =
      [snippet, area ? 'Affected area: ' + area : null]
        .filter((p): p is string => Boolean(p && p.length > 0))
        .join('  •  ') || title;
    out.push({
      id,
      title,
      event: it.capEvent ? it.capEvent.trim() : null,
      severity: mapCapSeverity(it.capSeverity),
      areaDesc: area,
      message,
    });
  }
  return out;
}

/**
 * Fetch + parse a public CAP feed into normalized alerts. SSRF-guarded (public
 * host only) so a configured feed cannot point the api at an internal host.
 */
export async function fetchCapAlerts(feedUrl: string): Promise<CapAlert[]> {
  if (!isPublicUrl(feedUrl)) {
    throw new Error(
      'CAP feed URL must be a public http(s) address (private, loopback, and link-local hosts are rejected)',
    );
  }
  await assertHostResolvesPublic(feedUrl);
  const feed = await capParser.parseURL(feedUrl);
  return mapCapItems((feed.items ?? []) as CapItem[]);
}
