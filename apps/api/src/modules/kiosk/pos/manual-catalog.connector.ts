import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  PosConnectorKind,
  type KioskCatalog,
  type KioskOrder,
  type PosConnector,
} from '@vewport/shared-types';
import { KioskCatalogEntity } from '../entities/kiosk-catalog.entity';

/**
 * The only POS connector that ships today: a passthrough over the operator's
 * own MANUAL catalog. `fetchCatalog` returns the org's most-recently-updated
 * manual catalog; `pushOrder` is a no-op that returns a local reference (the
 * order already lives in Vewport — there is no external POS/KDS to forward to).
 *
 * A real Square / Toast / Lightspeed / Odoo connector implements the same
 * {@link PosConnector} interface under its own {@link PosConnectorKind} and is
 * registered in {@link PosConnectorRegistry} with no change to the catalog or
 * order shapes.
 */
@Injectable()
export class ManualCatalogConnector implements PosConnector {
  readonly kind = PosConnectorKind.MANUAL;

  constructor(
    @InjectRepository(KioskCatalogEntity)
    private readonly catalogRepo: Repository<KioskCatalogEntity>,
  ) {}

  async fetchCatalog(organizationId: string): Promise<KioskCatalog> {
    const entity = await this.catalogRepo.findOne({
      where: { organizationId, source: PosConnectorKind.MANUAL },
      order: { updatedAt: 'DESC' },
    });
    if (!entity) {
      throw new NotFoundException(
        'No manual catalog exists for this organization',
      );
    }
    return {
      id: entity.id,
      organizationId: entity.organizationId,
      siteId: entity.siteId,
      name: entity.name,
      currency: entity.currency,
      source: entity.source,
      sections: entity.sections ?? [],
      items: entity.items ?? [],
      updatedAt: entity.updatedAt.toISOString(),
    };
  }

  async pushOrder(order: KioskOrder): Promise<{ externalRef: string }> {
    // No external POS/KDS to forward to — the order is already durable in
    // Vewport. Return a local reference so the caller has a stable handle.
    return { externalRef: 'vewport:' + order.id };
  }
}
