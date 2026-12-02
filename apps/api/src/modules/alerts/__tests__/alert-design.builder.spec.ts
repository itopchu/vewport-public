import { AlertSeverity } from '@vewport/shared-types';
import { buildAlertMessageDesign } from '../alert-design.builder';

/**
 * P2 — the message→DesignData builder. The output must be a valid `DesignData`
 * in the exact Fabric-JSON shape the shared renderer consumes (so a message
 * alert renders identically in designer + player), with the message text
 * present and a severity-appropriate full-bleed background.
 */
describe('buildAlertMessageDesign (P2)', () => {
  it('produces a full-bleed 1920×1080 DesignData carrying the message', () => {
    const d = buildAlertMessageDesign({
      message: 'Evacuate via the nearest exit.',
      title: 'Fire alarm',
      severity: AlertSeverity.CRITICAL,
    });

    expect(d.width).toBe(1920);
    expect(d.height).toBe(1080);
    // Top-level + both embedded background keys must agree (the bg-clobber guard).
    expect(d.backgroundColor).toBe('#7F1D1D');
    const cj = d.canvasJSON as Record<string, unknown>;
    expect(cj.background).toBe('#7F1D1D');
    expect(cj.backgroundColor).toBe('#7F1D1D');

    const objects = cj.objects as Array<Record<string, unknown>>;
    const texts = objects.filter((o) => o.type === 'textbox').map((o) => o.text);
    expect(texts).toContain('Fire alarm');
    expect(texts).toContain('Evacuate via the nearest exit.');
    // layerConfig must mirror the objects (designer layers panel).
    expect(d.layerConfig.length).toBe(objects.length);
  });

  it('styles by severity and uses a severity default title when omitted', () => {
    const info = buildAlertMessageDesign({ message: 'Notice', severity: AlertSeverity.INFO });
    const warning = buildAlertMessageDesign({ message: 'Heads up', severity: AlertSeverity.WARNING });
    const critical = buildAlertMessageDesign({ message: 'Danger', severity: AlertSeverity.CRITICAL });

    expect(info.backgroundColor).not.toBe(warning.backgroundColor);
    expect(warning.backgroundColor).not.toBe(critical.backgroundColor);

    const titleOf = (d: ReturnType<typeof buildAlertMessageDesign>): unknown => {
      const objects = (d.canvasJSON as { objects: Array<Record<string, unknown>> }).objects;
      return objects.find((o) => o.data && (o.data as { id: string }).id === 'alert-msg-title')?.text;
    };
    expect(titleOf(info)).toBe('Notice');
    expect(titleOf(warning)).toBe('Important update');
    expect(titleOf(critical)).toBe('Emergency alert');
  });

  it('is deterministic (same inputs ⇒ identical canvas, ignoring the timestamp)', () => {
    const a = buildAlertMessageDesign({ message: 'X', severity: AlertSeverity.WARNING });
    const b = buildAlertMessageDesign({ message: 'X', severity: AlertSeverity.WARNING });
    expect(a.canvasJSON).toEqual(b.canvasJSON);
    expect(a.layerConfig).toEqual(b.layerConfig);
  });

  it('truncates an over-long message + title to the persisted caps', () => {
    const d = buildAlertMessageDesign({
      message: 'm'.repeat(1000),
      title: 't'.repeat(500),
      severity: AlertSeverity.INFO,
    });
    const objects = (d.canvasJSON as { objects: Array<Record<string, unknown>> }).objects;
    const body = objects.find((o) => (o.data as { id: string }).id === 'alert-msg-body')?.text as string;
    const title = objects.find((o) => (o.data as { id: string }).id === 'alert-msg-title')?.text as string;
    expect(body.length).toBe(600);
    expect(title.length).toBe(200);
  });
});
