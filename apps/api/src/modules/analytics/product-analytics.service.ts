import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PostHog, type EventMessage, type PostHogOptions } from 'posthog-node';
import type { EnvConfig } from '../../config/app.config';

/**
 * A JSON-safe property bag for a server-side product-analytics event.
 *
 * PostHog accepts arbitrary JSON; we narrow to the primitive + nested-object
 * value types we actually emit so callers stay free of `any` and the compiler
 * still catches a stray function / symbol slipping into an event payload.
 */
export type AnalyticsPropertyValue =
  | string
  | number
  | boolean
  | null
  | AnalyticsPropertyValue[]
  | { [key: string]: AnalyticsPropertyValue };

export type AnalyticsProperties = Record<string, AnalyticsPropertyValue>;

/**
 * Group-level properties for `groupIdentify`. PostHog stores these against the
 * group (e.g. an organization) rather than a person, so plan / name / signup
 * channel attach to the workspace across every distinct id that belongs to it.
 */
export type AnalyticsGroupProperties = AnalyticsProperties;

/**
 * Server-side product-analytics emitter (PostHog).
 *
 * Wraps the `posthog-node` client. Mirrors how the SSO / CDN providers no-op
 * when unconfigured: if `POSTHOG_PROJECT_KEY` is empty every method is a
 * silent no-op, so the platform runs identically with analytics off. The
 * `distinctId` for server events is always the **organization id** — these
 * events are org-scoped, never user-scoped, so the funnel rolls up per
 * workspace.
 *
 * Failures are swallowed and logged: a telemetry hiccup must never break the
 * product path that emitted the event (an unrecorded `screen_first_play` is
 * strictly less bad than a player ingest that 500s because PostHog was down).
 */
@Injectable()
export class ProductAnalyticsService implements OnModuleDestroy {
  private readonly logger = new Logger(ProductAnalyticsService.name);
  private readonly client: PostHog | null;
  private readonly enabled: boolean;

  constructor(private readonly config: ConfigService<EnvConfig, true>) {
    const projectKey = this.config.get('POSTHOG_PROJECT_KEY', { infer: true });
    const host = this.config.get('POSTHOG_HOST', { infer: true });

    if (projectKey === undefined || projectKey.trim().length === 0) {
      this.enabled = false;
      this.client = null;
      this.logger.log(
        'ProductAnalyticsService disabled — POSTHOG_PROJECT_KEY is not set; ' +
          'all product-analytics events are no-ops.',
      );
      return;
    }

    const options: PostHogOptions = {
      host,
      // Server processes are long-lived; batch generously but flush often
      // enough that low-traffic instances still emit promptly. `onModuleDestroy`
      // drains whatever remains on shutdown.
      flushAt: 20,
      flushInterval: 10_000,
    };

    this.client = new PostHog(projectKey, options);
    this.enabled = true;
    this.logger.log(
      'ProductAnalyticsService enabled — emitting server events to ' + host + '.',
    );
  }

  /**
   * Capture a server-side product event for an organization.
   *
   * @param distinctId The organization id (server events are org-scoped).
   * @param event      The event name (snake_case, e.g. `screen_first_play`).
   * @param properties Optional JSON-safe event properties.
   */
  capture(
    distinctId: string,
    event: string,
    properties?: AnalyticsProperties,
  ): void {
    if (!this.enabled || this.client === null) return;
    try {
      const message: EventMessage = {
        distinctId,
        event,
        // The org is also the group, so every server event is attributable to
        // the `organization` group in PostHog without a separate identify.
        groups: { organization: distinctId },
      };
      if (properties !== undefined) {
        message.properties = properties;
      }
      this.client.capture(message);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'PostHog capture failed for event "' +
          event +
          '" (org ' +
          distinctId +
          '): ' +
          err.message,
      );
    }
  }

  /**
   * Identify / update the properties of an organization group.
   *
   * @param organizationId The org id — used as both the group key and the
   *                        event distinct id so the call is self-attributing.
   * @param properties     Group properties to set (plan, name, channel, …).
   */
  groupIdentify(
    organizationId: string,
    properties?: AnalyticsGroupProperties,
  ): void {
    if (!this.enabled || this.client === null) return;
    try {
      this.client.groupIdentify({
        groupType: 'organization',
        groupKey: organizationId,
        distinctId: organizationId,
        properties: properties ?? {},
      });
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'PostHog groupIdentify failed for org ' +
          organizationId +
          ': ' +
          err.message,
      );
    }
  }

  /**
   * Drain the in-flight event queue on shutdown so events buffered by
   * `flushAt` / `flushInterval` are not lost when the process exits.
   */
  async onModuleDestroy(): Promise<void> {
    if (this.client === null) return;
    try {
      await this.client.shutdown();
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn('PostHog shutdown failed: ' + err.message);
    }
  }
}
