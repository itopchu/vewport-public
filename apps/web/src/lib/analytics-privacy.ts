import type { CaptureResult } from 'posthog-js';
import type { AnalyticsEvent } from './analytics';

interface AnalyticsContext {
  projectKey: string;
  pathname: string;
  orgId: string | null;
}

const FUNNEL_EVENTS: ReadonlySet<string> = new Set<AnalyticsEvent>([
  'signup_completed', 'onboarding_completed', 'media_uploaded', 'design_created',
  'design_published', 'screen_paired', 'content_published',
]);
const SDK_EVENTS = new Set([
  '$pageview', '$pageleave', '$identify', '$groupidentify', '$autocapture', '$rageclick',
]);
const ROUTES = new Set([
  'activate', 'analytics', 'billing', 'brand', 'claim', 'compositions',
  'content-sources', 'dashboard', 'designs', 'designer', 'emergency-alerts',
  'forgot-password', 'help', 'invite', 'join', 'login', 'media',
  'notifications', 'onboarding', 'playlists', 'recordings', 'referrals',
  'register', 'reset-password', 'schedules', 'screen-groups', 'screens',
  'settings', 'share', 'sound', 'team', 'templates', 'verify-email',
  'video-walls', 'widgets',
]);
const CONTROL_TAGS = new Set([
  'a', 'button', 'div', 'form', 'input', 'label', 'li', 'ol',
  'p', 'path', 'select', 'span', 'svg', 'textarea', 'ul',
]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

function routeKey(pathname: string): string {
  const first = pathname.split('/')[1];
  if (!first) return 'home';
  return ROUTES.has(first) ? first : 'other';
}

/**
 * Rebuild the full envelope, excluding raw URLs, DOM chains, traits and initial
 * attribution. Linkable SDK/user/workspace UUIDs remain; this is not anonymous.
 */
export function sanitizeAnalyticsEvent(
  event: CaptureResult | null,
  context: AnalyticsContext,
): CaptureResult | null {
  if (!event || !isUuid(event.uuid)) return null;
  if (!FUNNEL_EVENTS.has(event.event) && !SDK_EVENTS.has(event.event)) return null;
  if (!event.properties || typeof event.properties !== 'object' || Array.isArray(event.properties)) return null;
  const original: Record<string, unknown> = event.properties;
  if (!isUuid(original.distinct_id)) return null;
  const properties: Record<string, unknown> = {
    token: context.projectKey,
    distinct_id: original.distinct_id,
    route: routeKey(context.pathname),
    $lib: 'web',
  };
  for (const key of ['$session_id', '$window_id', '$device_id']) {
    if (isUuid(original[key])) properties[key] = original[key];
  }
  for (const key of ['$is_identified', '$process_person_profile']) {
    if (typeof original[key] === 'boolean') properties[key] = original[key];
  }
  if (isUuid(context.orgId)) properties.$groups = { organization: context.orgId };
  if (event.event === '$identify' && isUuid(original.$anon_distinct_id)) {
    properties.$anon_distinct_id = original.$anon_distinct_id;
  }
  if (event.event === '$groupidentify') {
    if (!isUuid(context.orgId)) return null;
    properties.$group_type = 'organization';
    properties.$group_key = context.orgId;
  }
  if (event.event === 'signup_completed' && typeof original.referred === 'boolean') {
    properties.referred = original.referred;
  }
  if (event.event === 'onboarding_completed' && typeof original.seededSamples === 'boolean') {
    properties.seededSamples = original.seededSamples;
  }
  if (event.event === '$autocapture' || event.event === '$rageclick') {
    if (original.$event_type === 'click' || original.$event_type === 'change' || original.$event_type === 'submit') {
      properties.$event_type = original.$event_type;
    }
    if (Array.isArray(original.$elements)) {
      properties.$elements = original.$elements.slice(0, 8).flatMap((value: unknown) => {
        if (!value || typeof value !== 'object') return [];
        const element = value as Record<string, unknown>;
        if (typeof element.tag_name !== 'string' || !CONTROL_TAGS.has(element.tag_name)) return [];
        const cleaned: Record<string, string | number> = { tag_name: element.tag_name };
        for (const key of ['nth_child', 'nth_of_type']) {
          const position = element[key];
          if (typeof position === 'number' && Number.isInteger(position) && position >= 1 && position <= 10_000) {
            cleaned[key] = position;
          }
        }
        return [cleaned];
      });
    }
  }
  const cleaned: CaptureResult = { uuid: event.uuid, event: event.event, properties };
  if (event.timestamp instanceof Date && Number.isFinite(event.timestamp.getTime())) {
    cleaned.timestamp = event.timestamp;
  }
  return cleaned;
}
