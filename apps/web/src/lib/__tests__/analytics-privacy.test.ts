import { describe, expect, it } from 'vitest';
import type { CaptureResult } from 'posthog-js';
import { sanitizeAnalyticsEvent } from '../analytics-privacy';

const eventId = '11111111-1111-4111-8111-111111111111';
const identity = '22222222-2222-4222-8222-222222222222';
const orgId = '33333333-3333-4333-8333-333333333333';
const context = { projectKey: 'owned_synthetic_project', pathname: '/screens/private-name', orgId };
const event = (name = 'design_created', properties: Record<string, unknown> = {}): CaptureResult => ({
  uuid: eventId, event: name, properties: { distinct_id: identity, ...properties },
});

describe('dormant product-analytics final envelope policy', () => {
  it('drops original URL/DOM/profile content at every envelope level without mutation', () => {
    const input = Object.assign(event('$pageview', {
      token: 'PRIVATE_TOKEN', $current_url: 'PRIVATE_RESET', $pathname: 'PRIVATE_PATH',
      $referrer: 'PRIVATE_REFERRER', $initial_current_url: 'PRIVATE_INITIAL',
      $elements_chain: 'PRIVATE_CHAIN', $external_click_url: 'PRIVATE_SIGNED_URL',
      label: 'PRIVATE_LABEL', $set: { name: 'PRIVATE_NAME' }, $set_once: { email: 'PRIVATE_EMAIL' },
      $groups: { organization: 'PRIVATE_GROUP' },
    }), { $set: { name: 'PRIVATE_NAME' }, $set_once: { initial_url: 'PRIVATE_INITIAL' }, extra: 'PRIVATE_EXTRA' });
    const before = JSON.stringify(input);
    const output = sanitizeAnalyticsEvent(input, context);
    expect(output).not.toBeNull();
    expect(JSON.stringify(output)).not.toContain('PRIVATE_');
    expect(Object.keys(output ?? {}).sort()).toEqual(['event', 'properties', 'uuid']);
    expect(output?.properties).toEqual({
      token: context.projectKey, distinct_id: identity, route: 'screens',
      $lib: 'web', $groups: { organization: orgId },
    });
    expect(JSON.stringify(input)).toBe(before);
  });

  it.each([
    ['/reset-password', 'reset-password'],
    ['/invite/private-token', 'invite'],
    ['/verify-email/private-token', 'verify-email'],
    ['/share/private-token', 'share'],
    ['/screens/private-id/settings/private-name', 'screens'],
    ['/PRIVATE_CUSTOMER', 'other'],
    ['/', 'home'],
  ])('maps %s to a fixed route bucket', (pathname, expected) => {
    expect(sanitizeAnalyticsEvent(event('$pageview'), { ...context, pathname })?.properties.route).toBe(expected);
  });

  it.each([
    'signup_completed', 'onboarding_completed', 'media_uploaded', 'design_created',
    'design_published', 'screen_paired', 'content_published',
  ])('retains only the permitted booleans for %s', (name) => {
    const output = sanitizeAnalyticsEvent(event(name, {
      referred: true, seededSamples: false, arbitrary: 'PRIVATE_LABEL',
    }), context);
    expect(output?.event).toBe(name);
    expect(output?.properties.referred).toBe(name === 'signup_completed' ? true : undefined);
    expect(output?.properties.seededSamples).toBe(name === 'onboarding_completed' ? false : undefined);
    expect(output?.properties.arbitrary).toBeUndefined();
  });

  it('rejects strings masquerading as funnel booleans', () => {
    expect(sanitizeAnalyticsEvent(event('signup_completed', { referred: 'PRIVATE_LABEL' }), context)?.properties.referred).toBeUndefined();
  });

  it('rebuilds bounded structural click data without labels, hrefs or selectors', () => {
    const output = sanitizeAnalyticsEvent(event('$autocapture', {
      $event_type: 'click', $elements_chain: 'PRIVATE_CHAIN', $el_text: 'PRIVATE_LABEL',
      $external_click_url: 'PRIVATE_SIGNED_URL',
      $elements: [
        { tag_name: 'button', nth_child: 2, nth_of_type: 3, attr__href: 'PRIVATE_SIGNED_URL', attr__title: 'PRIVATE_LABEL', text: 'PRIVATE_LABEL' },
        { tag_name: 'PRIVATE_TAG', nth_child: 1 },
        { tag_name: 'span', nth_child: -1, nth_of_type: 'PRIVATE_POSITION' },
      ],
    }), context);
    expect(output?.properties.$elements).toEqual([
      { tag_name: 'button', nth_child: 2, nth_of_type: 3 }, { tag_name: 'span' },
    ]);
    expect(JSON.stringify(output)).not.toContain('PRIVATE_');
  });

  it('bounds element count and ignores unexpected action names', () => {
    const output = sanitizeAnalyticsEvent(event('$autocapture', {
      $event_type: 'PRIVATE_ACTION', $elements: Array.from({ length: 100 }, () => ({ tag_name: 'a', nth_child: 10_001 })),
    }), context);
    expect(output?.properties.$elements).toHaveLength(8);
    expect(output?.properties.$event_type).toBeUndefined();
  });

  it('allows validated linking UUIDs while dropping arbitrary identity strings', () => {
    const output = sanitizeAnalyticsEvent(event('$identify', {
      $anon_distinct_id: orgId, $session_id: eventId, $window_id: 'PRIVATE_LABEL',
      $device_id: identity, $is_identified: true, $process_person_profile: true,
    }), context);
    expect(output?.properties.$anon_distinct_id).toBe(orgId);
    expect(output?.properties.$session_id).toBe(eventId);
    expect(output?.properties.$window_id).toBeUndefined();
  });

  it('uses only the current validated organization, and omits a cleared group', () => {
    const input = event('$groupidentify', { $group_key: 'PRIVATE_STALE', $group_set: { name: 'PRIVATE_LABEL' } });
    const output = sanitizeAnalyticsEvent(input, context);
    expect(output?.properties.$group_type).toBe('organization');
    expect(output?.properties.$group_key).toBe(orgId);
    expect(output?.properties.$group_set).toBeUndefined();
    expect(sanitizeAnalyticsEvent(input, { ...context, orgId: null })).toBeNull();
    expect(sanitizeAnalyticsEvent(event(), { ...context, orgId: null })?.properties.$groups).toBeUndefined();
    expect(sanitizeAnalyticsEvent(event(), { ...context, orgId: 'PRIVATE_ORG' })?.properties.$groups).toBeUndefined();
  });

  it('drops unsupported events, invalid identifiers and malformed property objects', () => {
    for (const name of ['$exception', '$heatmaps_data', '$feature_flag_called', '$set', 'PRIVATE_EVENT']) {
      expect(sanitizeAnalyticsEvent(event(name), context)).toBeNull();
    }
    expect(sanitizeAnalyticsEvent(null, context)).toBeNull();
    expect(sanitizeAnalyticsEvent({ ...event(), uuid: 'PRIVATE_ID' }, context)).toBeNull();
    expect(sanitizeAnalyticsEvent(event('design_created', { distinct_id: 'PRIVATE_EMAIL' }), context)).toBeNull();
    expect(sanitizeAnalyticsEvent({ ...event(), properties: null } as unknown as CaptureResult, context)).toBeNull();
  });

  it('retains only valid SDK timestamps', () => {
    const time = new Date('2026-11-03T00:00:00.000Z');
    expect(sanitizeAnalyticsEvent({ ...event(), timestamp: time }, context)?.timestamp).toBe(time);
    expect(sanitizeAnalyticsEvent({ ...event(), timestamp: new Date('invalid') }, context)?.timestamp).toBeUndefined();
  });
});
