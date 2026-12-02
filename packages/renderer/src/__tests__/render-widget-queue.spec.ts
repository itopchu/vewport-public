import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renderDesignToDOM } from '../render';
import { makeDesign, mountContainer, widget } from './fixtures';

describe('renderDesignToDOM — Queue (now-serving) widget', () => {
  let host: HTMLDivElement;

  beforeEach(() => {
    host = mountContainer();
  });

  afterEach(() => {
    host?.remove();
  });

  it('renders the first data row as the current call (ticket → destination)', () => {
    const design = makeDesign(1920, 1080, [
      widget({
        id: 'q-1',
        elementType: 'widget_queue',
        config: {
          kind: 'queue',
          csv: 'Ticket,Please go to\nA23,Room 4\nA24,Room 2\nB10,Reception',
          hasHeader: true,
          ticketColumn: 0,
          destinationColumn: 1,
          title: 'Now serving',
          recentCount: 4,
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const root = handle.getElementById('q-1');
    const current = root?.querySelector(
      '[data-renderer-type="widget-queue-current"]',
    );
    expect(current?.textContent).toContain('A23');
    expect(current?.textContent).toContain('Room 4');
    // Recent calls are listed beneath the current one.
    const board = root?.querySelector('[data-renderer-type="widget-queue"]');
    expect(board?.textContent).toContain('A24');
    expect(board?.textContent).toContain('B10');
    handle.dispose();
  });

  it('is TICKET-ONLY — a name column in the data is never rendered', () => {
    const design = makeDesign(1920, 1080, [
      widget({
        id: 'q-2',
        elementType: 'widget_queue',
        config: {
          kind: 'queue',
          // A name column is present in the source data but must NOT appear:
          // the board reads only the ticket + destination columns.
          csv: 'Ticket,Name,Please go to\nA23,Jane Doe,Room 4',
          hasHeader: true,
          ticketColumn: 0,
          destinationColumn: 2,
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const board = handle
      .getElementById('q-2')
      ?.querySelector('[data-renderer-type="widget-queue"]');
    expect(board?.textContent).toContain('A23');
    expect(board?.textContent).toContain('Room 4');
    expect(board?.textContent).not.toContain('Jane Doe');
    handle.dispose();
  });

  it('shows a placeholder when there are no calls', () => {
    const design = makeDesign(1920, 1080, [
      widget({
        id: 'q-3',
        elementType: 'widget_queue',
        config: { kind: 'queue', csv: 'Ticket,Please go to', hasHeader: true },
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const current = handle
      .getElementById('q-3')
      ?.querySelector('[data-renderer-type="widget-queue-current"]');
    expect(current?.textContent).toBe('—');
    handle.dispose();
  });
});
