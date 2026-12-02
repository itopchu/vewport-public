import 'reflect-metadata';
import { WORKER_METADATA } from '@nestjs/bullmq/dist/bull.constants';
import {
  IDLE_TUNED_WORKER_OPTIONS,
  WORKER_DRAIN_DELAY_SECONDS,
  WORKER_STALLED_INTERVAL_MS,
} from '../worker-tuning.constants';
import { MediaProcessor } from '../media.processor';
import { ThumbnailProcessor } from '../thumbnail.processor';
import { OfficeConvertProcessor } from '../office-convert.processor';
import { WebhookDeliveryProcessor } from '../webhook-delivery.processor';
import { PreviewRecordingThumbnailProcessor } from '../preview-recording-thumbnail.processor';
import { PreviewRecordingHlsProcessor } from '../preview-recording-hls.processor';
import { ScreenRecordingProcessor } from '../screen-recording.processor';
import { AlertExpiryProcessor } from '../../modules/alerts/alert-expiry.processor';
import { LivestreamSnapshotProcessor } from '../../modules/screen-snapshots/workers/livestream-snapshot.processor';

/**
 * Idle-load tuning regression tests: EVERY BullMQ processor in the API must
 * carry the shared worker options as its `@Processor` second argument —
 * @nestjs/bullmq stamps that argument onto the class as WORKER_METADATA and
 * builds the Worker from it. A processor missing the metadata silently
 * reverts to BullMQ's 5s drainDelay / 30s stalledInterval polling.
 */

const ALL_PROCESSORS = [
  ['MediaProcessor', MediaProcessor],
  ['ThumbnailProcessor', ThumbnailProcessor],
  ['OfficeConvertProcessor', OfficeConvertProcessor],
  ['WebhookDeliveryProcessor', WebhookDeliveryProcessor],
  ['PreviewRecordingThumbnailProcessor', PreviewRecordingThumbnailProcessor],
  ['PreviewRecordingHlsProcessor', PreviewRecordingHlsProcessor],
  ['ScreenRecordingProcessor', ScreenRecordingProcessor],
  ['AlertExpiryProcessor', AlertExpiryProcessor],
  ['LivestreamSnapshotProcessor', LivestreamSnapshotProcessor],
] as const;

describe('worker tuning constants', () => {
  it('drainDelay is expressed in SECONDS (BullMQ blocks bzpopmin for this long)', () => {
    expect(WORKER_DRAIN_DELAY_SECONDS).toBe(60);
  });

  it('stalledInterval is expressed in MILLISECONDS', () => {
    expect(WORKER_STALLED_INTERVAL_MS).toBe(120_000);
  });

  it('the shared options object carries exactly the two tuned fields', () => {
    expect(IDLE_TUNED_WORKER_OPTIONS).toEqual({
      drainDelay: 60,
      stalledInterval: 120_000,
    });
  });
});

describe('every @Processor carries the idle-tuned worker options', () => {
  it.each(ALL_PROCESSORS)('%s', (_name, processorClass) => {
    const metadata: unknown = Reflect.getMetadata(
      WORKER_METADATA,
      processorClass,
    );
    expect(metadata).toEqual(IDLE_TUNED_WORKER_OPTIONS);
  });
});
