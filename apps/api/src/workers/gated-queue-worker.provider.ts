import type { FactoryProvider, InjectionToken, Type } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../config/app.config';

/**
 * Options for {@link gatedQueueWorkerProvider}. `dependencies` lists the
 * processor's constructor DI tokens IN ORDER; `create` receives the resolved
 * values and builds the instance.
 */
export interface GatedQueueWorkerOptions<T, TDeps extends readonly unknown[]> {
  /** The `@Processor` class this provider registers (also the DI token). */
  processor: Type<T>;
  /** DI tokens for the processor's constructor dependencies, in order. */
  dependencies: readonly InjectionToken[];
  /** Builds the processor from the resolved dependencies. */
  create: (...deps: TDeps) => T;
}

/**
 * Role-gating for shared BullMQ consumers (QUEUE_WORKERS_ENABLED).
 *
 * Every full-app process (api AND the recorder container, which boots the
 * same AppModule) would otherwise attach a duplicate copy of every shared
 * worker — doubling idle Redis polling and letting the recorder pick up
 * jobs it isn't provisioned for. This wraps a processor in the SAME
 * conditional-provider pattern the screen-recording / office-convert
 * workers already use (workers.module.ts): the factory returns `null` when
 * `QUEUE_WORKERS_ENABLED` is false, which Nest treats as a no-op provider,
 * so the `@Processor` worker is never registered in that process.
 *
 * Job-specific flags (RECORDER_WORKER_ENABLED, OFFICE_CONVERT_WORKER_ENABLED)
 * are unchanged and keep their own dedicated factories.
 */
export function gatedQueueWorkerProvider<T, TDeps extends readonly unknown[]>(
  options: GatedQueueWorkerOptions<T, TDeps>,
): FactoryProvider<T | null> {
  return {
    provide: options.processor,
    inject: [ConfigService, ...options.dependencies],
    useFactory: (
      config: ConfigService<EnvConfig, true>,
      ...deps: TDeps
    ): T | null => {
      if (!config.get('QUEUE_WORKERS_ENABLED', { infer: true })) {
        return null;
      }
      return options.create(...deps);
    },
  };
}
