import { Injectable, Logger } from '@nestjs/common';
import { PosConnectorKind, type PosConnector } from '@vewport/shared-types';
import { ManualCatalogConnector } from './manual-catalog.connector';

/**
 * Resolves a {@link PosConnector} by {@link PosConnectorKind}. Today the only
 * registered connector is the {@link ManualCatalogConnector} (kind MANUAL); a
 * future Square / Toast / Lightspeed / Odoo connector registers here and is
 * resolved through {@link resolve} with no other change. An unknown kind falls
 * back to the manual connector.
 */
@Injectable()
export class PosConnectorRegistry {
  private readonly logger = new Logger(PosConnectorRegistry.name);
  private readonly connectors = new Map<PosConnectorKind, PosConnector>();
  private readonly fallback: PosConnector;

  constructor(manual: ManualCatalogConnector) {
    this.fallback = manual;
    this.register(manual);
  }

  register(connector: PosConnector): void {
    this.connectors.set(connector.kind, connector);
  }

  resolve(kind: PosConnectorKind): PosConnector {
    const connector = this.connectors.get(kind);
    if (connector) {
      return connector;
    }
    if (kind !== PosConnectorKind.MANUAL) {
      this.logger.warn(
        'No POS connector registered for kind "' +
          kind +
          '"; falling back to the manual catalog connector.',
      );
    }
    return this.fallback;
  }

  default(): PosConnector {
    return this.fallback;
  }
}
