import { Injectable, Logger } from '@nestjs/common';

/** Server-derived tenant identity; no plugin code or credentials cross this signal. */
type WidgetPluginsChangedListener = (orgId: string) => void;

/** Leaf-module bridge from committed media writes to authenticated player refetch. */
@Injectable()
export class WidgetPluginsChangedSignalService {
  private readonly logger = new Logger(WidgetPluginsChangedSignalService.name);
  private readonly listeners = new Set<WidgetPluginsChangedListener>();

  subscribe(listener: WidgetPluginsChangedListener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  notifyChanged(orgId: string): void {
    for (const listener of this.listeners) {
      try {
        listener(orgId);
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error('Widget catalogue listener failed', err.stack);
      }
    }
  }
}
