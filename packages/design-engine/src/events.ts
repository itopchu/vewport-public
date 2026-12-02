import type { DesignEngineEvent } from '@vewport/shared-types';

export type EventHandler<P = unknown> = (payload: P) => void;

export class TypedEventBus {
  private readonly handlers = new Map<DesignEngineEvent, Set<EventHandler>>();

  on<P = unknown>(event: DesignEngineEvent, handler: EventHandler<P>): void {
    let bucket = this.handlers.get(event);
    if (!bucket) {
      bucket = new Set();
      this.handlers.set(event, bucket);
    }
    bucket.add(handler as EventHandler);
  }

  off<P = unknown>(event: DesignEngineEvent, handler: EventHandler<P>): void {
    const bucket = this.handlers.get(event);
    if (!bucket) {
      return;
    }
    bucket.delete(handler as EventHandler);
    if (bucket.size === 0) {
      this.handlers.delete(event);
    }
  }

  emit<P = unknown>(event: DesignEngineEvent, payload?: P): void {
    const bucket = this.handlers.get(event);
    if (!bucket) {
      return;
    }
    for (const handler of Array.from(bucket)) {
      handler(payload as P);
    }
  }

  clear(): void {
    this.handlers.clear();
  }

  listenerCount(event: DesignEngineEvent): number {
    return this.handlers.get(event)?.size ?? 0;
  }
}
