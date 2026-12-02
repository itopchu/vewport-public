import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { NotificationRuleKind } from '@vewport/shared-types';
import { normalizeConditionsForKind } from '../notification-conditions.util';

/**
 * Unit tests for {@link normalizeConditionsForKind} — the helper that
 * keeps a rule's `conditions` JSONB coherent with its `kind`.
 */
describe('normalizeConditionsForKind', () => {
  describe('SCREEN_OFFLINE', () => {
    it('returns a clean { minutes } object, dropping irrelevant fields', () => {
      const result = normalizeConditionsForKind(
        NotificationRuleKind.SCREEN_OFFLINE,
        { minutes: 15, percent: 90 },
      );
      expect(result).toEqual({ minutes: 15 });
    });

    it('rejects a missing minutes', () => {
      expect(() =>
        normalizeConditionsForKind(NotificationRuleKind.SCREEN_OFFLINE, {}),
      ).toThrow(BadRequestException);
    });

    it('rejects an out-of-range minutes', () => {
      expect(() =>
        normalizeConditionsForKind(NotificationRuleKind.SCREEN_OFFLINE, {
          minutes: 0,
        }),
      ).toThrow(BadRequestException);
      expect(() =>
        normalizeConditionsForKind(NotificationRuleKind.SCREEN_OFFLINE, {
          minutes: 10_081,
        }),
      ).toThrow(BadRequestException);
    });

    it('rejects a non-integer minutes', () => {
      expect(() =>
        normalizeConditionsForKind(NotificationRuleKind.SCREEN_OFFLINE, {
          minutes: 15.5,
        }),
      ).toThrow(BadRequestException);
    });
  });

  describe('STORAGE_THRESHOLD', () => {
    it('returns a clean { percent } object, dropping irrelevant fields', () => {
      const result = normalizeConditionsForKind(
        NotificationRuleKind.STORAGE_THRESHOLD,
        { minutes: 15, percent: 90 },
      );
      expect(result).toEqual({ percent: 90 });
    });

    it('rejects a missing percent', () => {
      expect(() =>
        normalizeConditionsForKind(NotificationRuleKind.STORAGE_THRESHOLD, {}),
      ).toThrow(BadRequestException);
    });

    it('rejects an out-of-range percent', () => {
      expect(() =>
        normalizeConditionsForKind(NotificationRuleKind.STORAGE_THRESHOLD, {
          percent: 0,
        }),
      ).toThrow(BadRequestException);
      expect(() =>
        normalizeConditionsForKind(NotificationRuleKind.STORAGE_THRESHOLD, {
          percent: 101,
        }),
      ).toThrow(BadRequestException);
    });
  });

  describe('PAIRING_CODE_EXPIRED', () => {
    it('returns an empty object, dropping any supplied fields', () => {
      const result = normalizeConditionsForKind(
        NotificationRuleKind.PAIRING_CODE_EXPIRED,
        { minutes: 15, percent: 90 },
      );
      expect(result).toEqual({});
    });
  });
});
