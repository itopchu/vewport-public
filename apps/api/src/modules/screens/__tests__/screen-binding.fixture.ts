import type { EntityManager } from 'typeorm';
import { ScreenStatus } from '@vewport/shared-types';
import type { PairResponseDto } from '../../player-api/dto/pair-response.dto';
import { Screen } from '../entities/screen.entity';
import { createScreenMutationFixture } from './screen-mutation.fixture';

/** Real public bind methods; synthetic pairing/config/audit and serialized DB seams. */
export function createScreenBindingFixture() {
  const f = createScreenMutationFixture();
  f.controls.interleave = false;
  Object.assign(f.rows(Screen)[0], { tokenHash: null, status: ScreenStatus.PAIRING, pairingLocked: false, isSample: false });
  const controls = { beforeMint: null as (() => void) | null, confirmation: false };
  const delivered: PairResponseDto[] = [];
  const transaction = f.manager.transaction.bind(f.manager);
  f.manager.transaction = (async <T>(work: (manager: EntityManager) => Promise<T>): Promise<T> => {
    controls.beforeMint?.();
    return transaction(work);
  }) as EntityManager['transaction'];
  const record = (event: string) => f.events.push(event + ':' + String(f.manager.queryRunner?.isTransactionActive));
  Object.defineProperties(f.service, {
    organizations: { value: { findById: async () => ({ id: 'org-1', name: 'Synthetic workspace', disableSelfServicePairing: false }) } },
    screenQuota: { value: { assertCanPairWithinQuota: async (_orgId: string, manager: EntityManager) => {
      if (manager !== f.manager || !manager.queryRunner?.isTransactionActive) throw new Error('Quota outside mint transaction');
      record('quota');
    } } },
    config: { value: { get: () => controls.confirmation } },
    pairing: { value: {
      consumeDeviceCode: async () => { record('consume-code'); return { deviceId: 'device-1' }; },
      consumeVerificationPhrase: async () => { record('consume-phrase'); return true; },
      stashClaim: async (_deviceId: string, bundle: PairResponseDto) => { record('stash-claim'); delivered.push(bundle); },
    } },
    playerConfigBuilder: { value: {
      buildFromResolved: async () => { record('build-config'); return {}; },
      toScreenResponse: (screen: Screen) => ({ id: screen.id, name: screen.name, enabled: screen.enabled }),
    } },
    recordPairingAudit: { value: async () => record('audit') },
  });
  return { ...f, bindControls: controls, delivered };
}
