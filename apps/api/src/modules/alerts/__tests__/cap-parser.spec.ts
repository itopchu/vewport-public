import { AlertSeverity } from '@vewport/shared-types';
import { mapCapItems, mapCapSeverity } from '../cap-parser';

/**
 * P2c — CAP feed mapping (pure functions; no network). The poller itself is
 * env-gated/dark and exercised separately.
 */
describe('cap-parser (P2c)', () => {
  describe('mapCapSeverity', () => {
    it('maps CAP severities to in-app severities', () => {
      expect(mapCapSeverity('Extreme')).toBe(AlertSeverity.CRITICAL);
      expect(mapCapSeverity('Severe')).toBe(AlertSeverity.CRITICAL);
      expect(mapCapSeverity('Moderate')).toBe(AlertSeverity.WARNING);
      expect(mapCapSeverity('Minor')).toBe(AlertSeverity.INFO);
      expect(mapCapSeverity('Unknown')).toBe(AlertSeverity.INFO);
      expect(mapCapSeverity(undefined)).toBe(AlertSeverity.INFO);
      expect(mapCapSeverity('')).toBe(AlertSeverity.INFO);
    });
  });

  describe('mapCapItems', () => {
    it('normalizes feed items into CapAlerts with a stable id + composed message', () => {
      const alerts = mapCapItems([
        {
          guid: 'urn:oid:1.2.3',
          title: 'Tornado Warning',
          contentSnippet: 'A tornado was detected.',
          capEvent: 'Tornado Warning',
          capSeverity: 'Extreme',
          capAreaDesc: 'Travis County',
        },
      ]);
      expect(alerts).toHaveLength(1);
      const a = alerts[0]!;
      expect(a.id).toBe('urn:oid:1.2.3');
      expect(a.title).toBe('Tornado Warning');
      expect(a.event).toBe('Tornado Warning');
      expect(a.severity).toBe(AlertSeverity.CRITICAL);
      expect(a.areaDesc).toBe('Travis County');
      expect(a.message).toContain('A tornado was detected.');
      expect(a.message).toContain('Travis County');
    });

    it('falls back through guid → id → link → title for the dedup id, and drops id-less items', () => {
      const alerts = mapCapItems([
        { id: 'id-2', title: 'B' },
        { link: 'https://x/3', title: 'C' },
        { title: 'D' },
        { contentSnippet: 'no identity at all' }, // dropped (no id, no title)
      ]);
      expect(alerts.map((a) => a.id)).toEqual(['id-2', 'https://x/3', 'D']);
    });

    it('uses the event name as the title when the entry has no title', () => {
      const alerts = mapCapItems([
        { guid: 'g1', capEvent: 'Flash Flood Warning', capSeverity: 'Severe' },
      ]);
      expect(alerts[0]!.title).toBe('Flash Flood Warning');
      expect(alerts[0]!.severity).toBe(AlertSeverity.CRITICAL);
    });
  });
});
