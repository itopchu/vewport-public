import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { randomUUID } from 'node:crypto';
import {
  DEFAULT_KIOSK_THEME,
  getKioskTemplate,
  KioskAppSource,
  KioskOrderStatus,
  KioskPaymentStatus,
  PaymentProviderKind,
  QueueTicketStatus,
  type KioskApp,
  type KioskCatalog,
  type KioskCatalogItem,
  type KioskCatalogSection,
  type KioskOrder,
  type KioskOrderItem,
  type KioskTheme,
  type QueueBoardRow,
  type QueueTicket,
  type ScreenCapabilities,
  type ScreenInputEnvelope,
} from '@vewport/shared-types';
import { Screen } from '../screens/entities/screen.entity';
import { SitesService } from '../sites/sites.service';
import { KioskAppEntity } from './entities/kiosk-app.entity';
import { KioskCatalogEntity } from './entities/kiosk-catalog.entity';
import { KioskOrderEntity } from './entities/kiosk-order.entity';
import { QueueTicketEntity } from './entities/queue-ticket.entity';
import { CreateKioskAppDto } from './dto/create-kiosk-app.dto';
import { UpdateKioskAppDto } from './dto/update-kiosk-app.dto';
import { CreateCatalogDto, UpdateCatalogDto } from './dto/upsert-catalog.dto';
import { SubmitOrderDto } from './dto/submit-order.dto';
import { PaymentProviderRegistry } from './payment/payment-provider.registry';
import { PosConnectorRegistry } from './pos/pos-connector.registry';

/** Result of routing one inbound kiosk interaction, returned to the gateway. */
export interface KioskEventOutcome {
  /** Short one-line summary for the operator activity feed. */
  summary: string;
  /**
   * The site (location) the interaction belongs to (the screen's site). The
   * gateway spreads this into the {@link KioskActivityEvent} it fans out so the
   * dashboard activity feed is site-scoped.
   */
  siteId: string;
  orderId?: string;
  queueNumber?: number;
}

/** Legal next states for an operator-driven order status transition. */
const ORDER_TRANSITIONS: Record<KioskOrderStatus, readonly KioskOrderStatus[]> = {
  [KioskOrderStatus.CART]: [KioskOrderStatus.SUBMITTED, KioskOrderStatus.CANCELLED],
  [KioskOrderStatus.SUBMITTED]: [KioskOrderStatus.PREPARING, KioskOrderStatus.CANCELLED],
  [KioskOrderStatus.PREPARING]: [KioskOrderStatus.READY, KioskOrderStatus.CANCELLED],
  [KioskOrderStatus.READY]: [KioskOrderStatus.COMPLETED, KioskOrderStatus.CANCELLED],
  [KioskOrderStatus.COMPLETED]: [],
  [KioskOrderStatus.CANCELLED]: [],
};

@Injectable()
export class KioskService {
  private readonly logger = new Logger(KioskService.name);

  constructor(
    @InjectRepository(KioskAppEntity)
    private readonly appRepo: Repository<KioskAppEntity>,
    @InjectRepository(KioskCatalogEntity)
    private readonly catalogRepo: Repository<KioskCatalogEntity>,
    @InjectRepository(KioskOrderEntity)
    private readonly orderRepo: Repository<KioskOrderEntity>,
    @InjectRepository(QueueTicketEntity)
    private readonly ticketRepo: Repository<QueueTicketEntity>,
    @InjectRepository(Screen)
    private readonly screenRepo: Repository<Screen>,
    private readonly sites: SitesService,
    private readonly payments: PaymentProviderRegistry,
    private readonly pos: PosConnectorRegistry,
  ) {}

  // ---- Kiosk Apps ----

  async createApp(
    orgId: string,
    siteId: string,
    dto: CreateKioskAppDto,
  ): Promise<KioskApp> {
    this.assertAppShape(
      dto.source,
      dto.appUrl,
      dto.hostedKey,
      dto.designId,
      dto.templateId,
    );
    if (dto.catalogId) {
      await this.findCatalogOrFail(orgId, siteId, dto.catalogId);
    }
    const isTemplate = dto.source === KioskAppSource.TEMPLATE;
    const entity = this.appRepo.create({
      id: randomUUID(),
      organizationId: orgId,
      siteId,
      name: dto.name.trim(),
      source: dto.source,
      appUrl: dto.appUrl ?? null,
      hostedKey: dto.hostedKey ?? null,
      designId: dto.designId ?? null,
      templateId: isTemplate ? (dto.templateId ?? null) : null,
      theme: isTemplate ? this.normalizeTheme(dto.theme) : null,
      interactive: dto.interactive ?? true,
      allowForms: dto.allowForms ?? false,
      requiredCapabilities: (dto.requiredCapabilities ?? {}) as ScreenCapabilities,
      catalogId: dto.catalogId ?? null,
      idleTimeoutSec: dto.idleTimeoutSec ?? 60,
    });
    const saved = await this.appRepo.save(entity);
    this.logger.log(
      'Created kiosk app ' + saved.id + ' (' + saved.source + ') in org ' +
        orgId + ' site ' + siteId,
    );
    return this.toApp(saved);
  }

  async listApps(orgId: string, siteId: string): Promise<KioskApp[]> {
    const rows = await this.appRepo.find({
      where: { organizationId: orgId, siteId },
      order: { createdAt: 'DESC' },
    });
    return rows.map((r) => this.toApp(r));
  }

  async getApp(orgId: string, siteId: string, id: string): Promise<KioskApp> {
    return this.toApp(await this.findAppOrFail(orgId, siteId, id));
  }

  async updateApp(
    orgId: string,
    siteId: string,
    id: string,
    dto: UpdateKioskAppDto,
  ): Promise<KioskApp> {
    const entity = await this.findAppOrFail(orgId, siteId, id);
    const nextSource = dto.source ?? entity.source;
    this.assertAppShape(
      nextSource,
      dto.appUrl ?? entity.appUrl ?? undefined,
      dto.hostedKey ?? entity.hostedKey ?? undefined,
      dto.designId ?? entity.designId ?? undefined,
      dto.templateId ?? entity.templateId ?? undefined,
    );
    if (dto.catalogId !== undefined && dto.catalogId !== null) {
      await this.findCatalogOrFail(orgId, siteId, dto.catalogId);
    }

    if (dto.name !== undefined) entity.name = dto.name.trim();
    if (dto.source !== undefined) entity.source = dto.source;
    if (dto.appUrl !== undefined) entity.appUrl = dto.appUrl || null;
    if (dto.hostedKey !== undefined) entity.hostedKey = dto.hostedKey || null;
    if (dto.designId !== undefined) entity.designId = dto.designId || null;
    if (dto.templateId !== undefined) entity.templateId = dto.templateId || null;
    if (dto.theme !== undefined) {
      entity.theme = dto.theme ? this.normalizeTheme(dto.theme) : null;
    }
    if (dto.interactive !== undefined) entity.interactive = dto.interactive;
    if (dto.allowForms !== undefined) entity.allowForms = dto.allowForms;
    if (dto.requiredCapabilities !== undefined) {
      entity.requiredCapabilities = dto.requiredCapabilities as ScreenCapabilities;
    }
    if (dto.catalogId !== undefined) entity.catalogId = dto.catalogId || null;
    if (dto.idleTimeoutSec !== undefined) entity.idleTimeoutSec = dto.idleTimeoutSec;

    // Keep template fields coherent with the source: a non-template app never
    // carries a template id / theme.
    if (entity.source !== KioskAppSource.TEMPLATE) {
      entity.templateId = null;
      entity.theme = null;
    } else if (entity.theme === null) {
      // A template app always has a theme (default look) so the runtime renders.
      entity.theme = DEFAULT_KIOSK_THEME;
    }

    const saved = await this.appRepo.save(entity);
    this.logger.log('Updated kiosk app ' + id + ' in org ' + orgId + ' site ' + siteId);
    return this.toApp(saved);
  }

  async removeApp(orgId: string, siteId: string, id: string): Promise<void> {
    const entity = await this.findAppOrFail(orgId, siteId, id);
    await this.appRepo.remove(entity);
    this.logger.log('Deleted kiosk app ' + id + ' in org ' + orgId + ' site ' + siteId);
  }

  /**
   * Clone a Kiosk App from the source `siteId` into `targetSiteId` (same org).
   * Most stores share the same kiosk setup, so an operator replicates a
   * configured app to another location wholesale. All fields are copied; if the
   * source app sells from a catalog, that catalog is also cloned into the target
   * site (so the new app references a menu that actually lives in its own site,
   * keeping two-level isolation intact) and the clone points at it. A new id is
   * minted. No dedup: cloning into a site that already has a same-name app just
   * creates another copy.
   */
  async cloneApp(
    orgId: string,
    siteId: string,
    appId: string,
    targetSiteId: string,
  ): Promise<KioskApp> {
    const source = await this.findAppOrFail(orgId, siteId, appId);
    await this.assertTargetSiteOrFail(orgId, siteId, targetSiteId);

    // If the source app sells from a catalog, clone that catalog into the target
    // site first so the new app references a menu inside its own site.
    let targetCatalogId: string | null = null;
    if (source.catalogId) {
      const clonedCatalog = await this.cloneCatalog(
        orgId,
        siteId,
        source.catalogId,
        targetSiteId,
      );
      targetCatalogId = clonedCatalog.id;
    }

    const entity = this.appRepo.create({
      id: randomUUID(),
      organizationId: orgId,
      siteId: targetSiteId,
      name: source.name,
      source: source.source,
      appUrl: source.appUrl,
      hostedKey: source.hostedKey,
      designId: source.designId,
      templateId: source.templateId,
      theme: source.theme,
      interactive: source.interactive,
      allowForms: source.allowForms,
      requiredCapabilities: source.requiredCapabilities ?? ({} as ScreenCapabilities),
      catalogId: targetCatalogId,
      idleTimeoutSec: source.idleTimeoutSec,
    });
    const saved = await this.appRepo.save(entity);
    this.logger.log(
      'Cloned kiosk app ' + appId + ' (site ' + siteId + ') → ' + saved.id +
        ' (site ' + targetSiteId + ') in org ' + orgId +
        (targetCatalogId ? ' with cloned catalog ' + targetCatalogId : ''),
    );
    return this.toApp(saved);
  }

  // ---- Catalogs ----

  async createCatalog(
    orgId: string,
    siteId: string,
    dto: CreateCatalogDto,
  ): Promise<KioskCatalog> {
    const { sections, items } = this.normalizeCatalog(dto.sections, dto.items, dto.currency);
    const entity = this.catalogRepo.create({
      id: randomUUID(),
      organizationId: orgId,
      siteId,
      name: dto.name.trim(),
      currency: dto.currency.toUpperCase(),
      sections,
      items,
    });
    const saved = await this.catalogRepo.save(entity);
    this.logger.log(
      'Created kiosk catalog ' + saved.id + ' (' + items.length + ' items) in org ' +
        orgId + ' site ' + siteId,
    );
    return this.toCatalog(saved);
  }

  async listCatalogs(orgId: string, siteId: string): Promise<KioskCatalog[]> {
    const rows = await this.catalogRepo.find({
      where: { organizationId: orgId, siteId },
      order: { createdAt: 'DESC' },
    });
    return rows.map((r) => this.toCatalog(r));
  }

  async getCatalog(
    orgId: string,
    siteId: string,
    id: string,
  ): Promise<KioskCatalog> {
    return this.toCatalog(await this.findCatalogOrFail(orgId, siteId, id));
  }

  async updateCatalog(
    orgId: string,
    siteId: string,
    id: string,
    dto: UpdateCatalogDto,
  ): Promise<KioskCatalog> {
    const entity = await this.findCatalogOrFail(orgId, siteId, id);
    if (dto.name !== undefined) entity.name = dto.name.trim();
    if (dto.currency !== undefined) entity.currency = dto.currency.toUpperCase();
    if (dto.sections !== undefined || dto.items !== undefined) {
      const { sections, items } = this.normalizeCatalog(
        dto.sections ?? entity.sections,
        dto.items ?? entity.items,
        entity.currency,
      );
      entity.sections = sections;
      entity.items = items;
    }
    const saved = await this.catalogRepo.save(entity);
    this.logger.log('Updated kiosk catalog ' + id + ' in org ' + orgId + ' site ' + siteId);
    return this.toCatalog(saved);
  }

  async removeCatalog(orgId: string, siteId: string, id: string): Promise<void> {
    const entity = await this.findCatalogOrFail(orgId, siteId, id);
    await this.catalogRepo.remove(entity);
    this.logger.log('Deleted kiosk catalog ' + id + ' in org ' + orgId + ' site ' + siteId);
  }

  /**
   * Clone a catalog (menu) from the source `siteId` into `targetSiteId` (same
   * org). Copies name + currency + sections + items into a brand-new catalog
   * with a new id. Used both directly (clone a menu to another store) and by
   * {@link cloneApp} when the source app sells from a catalog. No dedup: a
   * same-name catalog in the target site just gets another copy.
   */
  async cloneCatalog(
    orgId: string,
    siteId: string,
    catalogId: string,
    targetSiteId: string,
  ): Promise<KioskCatalog> {
    const source = await this.findCatalogOrFail(orgId, siteId, catalogId);
    await this.assertTargetSiteOrFail(orgId, siteId, targetSiteId);

    const entity = this.catalogRepo.create({
      id: randomUUID(),
      organizationId: orgId,
      siteId: targetSiteId,
      name: source.name,
      currency: source.currency,
      source: source.source,
      sections: (source.sections ?? []).map((s) => ({ ...s })),
      items: (source.items ?? []).map((i) => ({ ...i })),
    });
    const saved = await this.catalogRepo.save(entity);
    this.logger.log(
      'Cloned kiosk catalog ' + catalogId + ' (site ' + siteId + ') → ' +
        saved.id + ' (site ' + targetSiteId + ') in org ' + orgId,
    );
    return this.toCatalog(saved);
  }

  // ---- Orders ----

  async submitOrder(orgId: string, dto: SubmitOrderDto): Promise<KioskOrder> {
    // The site is authoritative from the ordering screen — the order physically
    // happens at the screen's location, so it can never cross-contaminate sites.
    const screen = await this.findScreenOrFail(orgId, dto.screenId);
    const siteId = screen.siteId;
    const catalog = await this.findCatalogOrFail(orgId, siteId, dto.catalogId);
    const byId = new Map(catalog.items.map((i) => [i.id, i]));

    const items: KioskOrderItem[] = dto.items.map((line) => {
      const catalogItem = byId.get(line.catalogItemId);
      if (!catalogItem) {
        throw new BadRequestException(
          'Catalog item ' + line.catalogItemId + ' is not in catalog ' + catalog.id,
        );
      }
      if (catalogItem.soldOut) {
        throw new BadRequestException(
          'Item "' + catalogItem.name + '" is sold out',
        );
      }
      const unitPriceMinor = catalogItem.priceMinor;
      return {
        id: randomUUID(),
        catalogItemId: catalogItem.id,
        name: catalogItem.name,
        quantity: line.quantity,
        unitPriceMinor,
        modifiers: line.modifiers ?? [],
        lineTotalMinor: unitPriceMinor * line.quantity,
      };
    });

    const subtotalMinor = items.reduce((sum, i) => sum + i.lineTotalMinor, 0);
    const taxMinor = 0; // v1: tax handled at the till; tax config arrives with payment.
    const totalMinor = subtotalMinor + taxMinor;

    // Persist the order first so the queue ticket + payment draft can reference it.
    const order = await this.orderRepo.save(
      this.orderRepo.create({
        id: randomUUID(),
        organizationId: orgId,
        siteId,
        screenId: dto.screenId,
        sessionId: null,
        status: KioskOrderStatus.SUBMITTED,
        items,
        subtotalMinor,
        taxMinor,
        totalMinor,
        currency: catalog.currency,
        queueNumber: null,
        paymentStatus: KioskPaymentStatus.NONE,
        paymentProvider: PaymentProviderKind.NONE,
        paymentRef: null,
        note: dto.note?.trim() ? dto.note.trim() : null,
      }),
    );

    // Issue the now-serving number (scoped per SITE, not per screen).
    const queueNumber = await this.nextQueueNumber(orgId, siteId);
    await this.ticketRepo.save(
      this.ticketRepo.create({
        id: randomUUID(),
        organizationId: orgId,
        siteId,
        screenId: dto.screenId,
        orderId: order.id,
        number: queueNumber,
        label: null,
        status: QueueTicketStatus.WAITING,
        calledAt: null,
      }),
    );
    order.queueNumber = queueNumber;

    // Payment seam — no-op today (collect at the till); records the outcome so a
    // real provider can attach later without changing this flow.
    const provider = this.payments.default();
    const payment = await provider.createIntent({
      orderId: order.id,
      amountMinor: totalMinor,
      currency: catalog.currency,
      screenId: dto.screenId,
    });
    order.paymentStatus = payment.status;
    order.paymentProvider = provider.kind;
    order.paymentRef = payment.providerRef;

    const saved = await this.orderRepo.save(order);

    // POS seam — best-effort push to a KDS/POS (no-op for the manual connector).
    try {
      await this.pos.default().pushOrder(this.toOrder(saved));
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'POS pushOrder failed for order ' + saved.id + ': ' + err.message,
      );
    }

    this.logger.log(
      'Submitted kiosk order ' + saved.id + ' (#' + queueNumber + ', ' +
        items.length + ' items, ' + totalMinor + ' ' + catalog.currency +
        ') on screen ' + dto.screenId + ' in org ' + orgId + ' site ' + siteId,
    );
    return this.toOrder(saved);
  }

  async listOrders(
    orgId: string,
    siteId: string,
    filter: { status?: KioskOrderStatus; screenId?: string },
  ): Promise<KioskOrder[]> {
    const rows = await this.orderRepo.find({
      where: {
        organizationId: orgId,
        siteId,
        ...(filter.status ? { status: filter.status } : {}),
        ...(filter.screenId ? { screenId: filter.screenId } : {}),
      },
      order: { createdAt: 'DESC' },
      take: 200,
    });
    return rows.map((r) => this.toOrder(r));
  }

  async getOrder(orgId: string, siteId: string, id: string): Promise<KioskOrder> {
    return this.toOrder(await this.findOrderOrFail(orgId, siteId, id));
  }

  async updateOrderStatus(
    orgId: string,
    siteId: string,
    id: string,
    next: KioskOrderStatus,
  ): Promise<KioskOrder> {
    const order = await this.findOrderOrFail(orgId, siteId, id);
    const allowed = ORDER_TRANSITIONS[order.status];
    if (!allowed.includes(next)) {
      throw new BadRequestException(
        'Cannot move order from ' + order.status + ' to ' + next,
      );
    }
    order.status = next;
    const saved = await this.orderRepo.save(order);
    this.logger.log(
      'Order ' + id + ' → ' + next + ' in org ' + orgId + ' site ' + siteId,
    );
    return this.toOrder(saved);
  }

  // ---- Queue (the "number terminal") ----

  async getQueueBoard(
    orgId: string,
    siteId: string,
    screenId?: string,
  ): Promise<QueueBoardRow[]> {
    const rows = await this.ticketRepo.find({
      where: {
        organizationId: orgId,
        siteId,
        status: In([QueueTicketStatus.WAITING, QueueTicketStatus.CALLED]),
        ...(screenId ? { screenId } : {}),
      },
      order: { number: 'ASC' },
      take: 100,
    });
    return rows.map((r) => this.toBoardRow(r));
  }

  /**
   * Raw active tickets (WAITING/CALLED) for the operator's now-serving panel.
   * Unlike {@link getQueueBoard} (which projects display-only {@link
   * QueueBoardRow}s for the player widget), this returns full {@link
   * QueueTicket}s WITH ids so the operator can drive a SPECIFIC ticket
   * (call / served / no-show) from the KDS board.
   */
  async listTickets(
    orgId: string,
    siteId: string,
    screenId?: string,
  ): Promise<QueueTicket[]> {
    const rows = await this.ticketRepo.find({
      where: {
        organizationId: orgId,
        siteId,
        status: In([QueueTicketStatus.WAITING, QueueTicketStatus.CALLED]),
        ...(screenId ? { screenId } : {}),
      },
      order: { number: 'ASC' },
      take: 100,
    });
    return rows.map((r) => this.toTicket(r));
  }

  async callNext(
    orgId: string,
    siteId: string,
    screenId?: string,
  ): Promise<QueueTicket> {
    const ticket = await this.ticketRepo.findOne({
      where: {
        organizationId: orgId,
        siteId,
        status: QueueTicketStatus.WAITING,
        ...(screenId ? { screenId } : {}),
      },
      order: { number: 'ASC' },
    });
    if (!ticket) {
      throw new NotFoundException('No waiting tickets to call');
    }
    ticket.status = QueueTicketStatus.CALLED;
    ticket.calledAt = new Date();
    const saved = await this.ticketRepo.save(ticket);
    this.logger.log(
      'Called queue #' + saved.number + ' in org ' + orgId + ' site ' + siteId +
        (screenId ? ' (screen ' + screenId + ')' : ''),
    );
    return this.toTicket(saved);
  }

  async updateTicketStatus(
    orgId: string,
    siteId: string,
    id: string,
    status: QueueTicketStatus,
  ): Promise<QueueTicket> {
    const ticket = await this.findTicketOrFail(orgId, siteId, id);
    if (
      status === QueueTicketStatus.WAITING &&
      ticket.status !== QueueTicketStatus.WAITING
    ) {
      throw new BadRequestException('A ticket cannot be returned to waiting');
    }
    ticket.status = status;
    if (status === QueueTicketStatus.CALLED && !ticket.calledAt) {
      ticket.calledAt = new Date();
    }
    const saved = await this.ticketRepo.save(ticket);
    this.logger.log(
      'Queue ticket ' + id + ' → ' + status + ' in org ' + orgId + ' site ' + siteId,
    );
    return this.toTicket(saved);
  }

  // ---- Inbound interaction events (from the player, via the gateway) ----

  /**
   * Route one inbound kiosk interaction. The screen (and therefore the org) is
   * resolved by the gateway from the socket-bound token — this method trusts
   * `screen` and never reads an org/screen id off the wire.
   */
  async handleInputEvent(
    screen: Screen,
    envelope: ScreenInputEnvelope,
  ): Promise<KioskEventOutcome> {
    const { event } = envelope;
    const siteId = screen.siteId;
    switch (event.action) {
      case 'order:submit': {
        const dto = this.parseOrderEventData(screen.id, event.data);
        const order = await this.submitOrder(screen.organizationId, dto);
        return {
          summary:
            'Order #' + String(order.queueNumber ?? '?') + ' submitted (' +
            order.items.length + ' items)',
          siteId,
          orderId: order.id,
          queueNumber: order.queueNumber ?? undefined,
        };
      }
      case 'queue:call': {
        const ticket = await this.callNext(
          screen.organizationId,
          siteId,
          screen.id,
        );
        return {
          summary: 'Called #' + ticket.number,
          siteId,
          queueNumber: ticket.number,
        };
      }
      case 'session:start':
        return { summary: 'Customer started a session', siteId };
      case 'session:end':
        return { summary: 'Customer ended a session', siteId };
      case 'navigate':
        return {
          summary:
            'Navigated' + (event.sourceId ? ' to ' + event.sourceId : ''),
          siteId,
        };
      case 'tap':
        return {
          summary: 'Tapped' + (event.sourceId ? ' ' + event.sourceId : ''),
          siteId,
        };
      case 'order:update':
        return { summary: 'Updated their order', siteId };
      case 'custom':
      default:
        return {
          summary: 'Interaction' + (event.sourceId ? ': ' + event.sourceId : ''),
          siteId,
        };
    }
  }

  // ---- Helpers ----

  private parseOrderEventData(
    screenId: string,
    data: Record<string, unknown> | undefined,
  ): SubmitOrderDto {
    if (!data || typeof data !== 'object') {
      throw new BadRequestException('order:submit requires a data payload');
    }
    const catalogId = data['catalogId'];
    if (typeof catalogId !== 'string' || catalogId.length === 0) {
      throw new BadRequestException('order:submit requires a catalogId');
    }
    const rawItems = data['items'];
    if (!Array.isArray(rawItems) || rawItems.length === 0) {
      throw new BadRequestException('order:submit requires at least one item');
    }
    const items = rawItems.map((raw): SubmitOrderDto['items'][number] => {
      const item = raw as Record<string, unknown>;
      const catalogItemId = item['catalogItemId'];
      const quantity = item['quantity'];
      if (typeof catalogItemId !== 'string' || catalogItemId.length === 0) {
        throw new BadRequestException('each item needs a catalogItemId');
      }
      if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1) {
        throw new BadRequestException('each item needs a positive integer quantity');
      }
      const modifiers = Array.isArray(item['modifiers'])
        ? (item['modifiers'] as unknown[]).filter(
            (m): m is string => typeof m === 'string',
          )
        : undefined;
      return { catalogItemId, quantity, ...(modifiers ? { modifiers } : {}) };
    });
    const note = typeof data['note'] === 'string' ? (data['note'] as string) : undefined;
    return { screenId, catalogId, items, ...(note ? { note } : {}) };
  }

  /**
   * Next now-serving number, scoped per SITE: each location runs its own ticket
   * sequence so two stores under one org never collide on numbers.
   */
  private async nextQueueNumber(orgId: string, siteId: string): Promise<number> {
    const row = await this.ticketRepo
      .createQueryBuilder('t')
      .select('COALESCE(MAX(t.number), 0)', 'max')
      .where('t.organizationId = :orgId', { orgId })
      .andWhere('t.siteId = :siteId', { siteId })
      .getRawOne<{ max: string | number }>();
    return Number(row?.max ?? 0) + 1;
  }

  private normalizeCatalog(
    sections: KioskCatalogSection[] | CreateCatalogDto['sections'],
    items: KioskCatalogItem[] | CreateCatalogDto['items'],
    currency: string,
  ): { sections: KioskCatalogSection[]; items: KioskCatalogItem[] } {
    const cur = currency.toUpperCase();
    const normSections: KioskCatalogSection[] = sections.map((s) => ({
      id: s.id ?? randomUUID(),
      name: s.name,
      position: s.position,
    }));
    const sectionIds = new Set(normSections.map((s) => s.id));
    const normItems: KioskCatalogItem[] = items.map((i) => ({
      id: i.id ?? randomUUID(),
      name: i.name,
      description: i.description ?? null,
      priceMinor: i.priceMinor,
      currency: 'currency' in i && typeof i.currency === 'string' ? i.currency : cur,
      soldOut: i.soldOut ?? false,
      imageUrl: i.imageUrl ?? null,
      sectionId:
        i.sectionId && sectionIds.has(i.sectionId) ? i.sectionId : null,
    }));
    return { sections: normSections, items: normItems };
  }

  private async findAppOrFail(
    orgId: string,
    siteId: string,
    id: string,
  ): Promise<KioskAppEntity> {
    const entity = await this.appRepo.findOne({
      where: { id, organizationId: orgId, siteId },
    });
    if (!entity) {
      throw new NotFoundException('Kiosk app ' + id + ' not found in this site');
    }
    return entity;
  }

  private async findCatalogOrFail(
    orgId: string,
    siteId: string,
    id: string,
  ): Promise<KioskCatalogEntity> {
    const entity = await this.catalogRepo.findOne({
      where: { id, organizationId: orgId, siteId },
    });
    if (!entity) {
      throw new NotFoundException('Catalog ' + id + ' not found in this site');
    }
    return entity;
  }

  private async findOrderOrFail(
    orgId: string,
    siteId: string,
    id: string,
  ): Promise<KioskOrderEntity> {
    const entity = await this.orderRepo.findOne({
      where: { id, organizationId: orgId, siteId },
    });
    if (!entity) {
      throw new NotFoundException('Order ' + id + ' not found in this site');
    }
    return entity;
  }

  private async findTicketOrFail(
    orgId: string,
    siteId: string,
    id: string,
  ): Promise<QueueTicketEntity> {
    const entity = await this.ticketRepo.findOne({
      where: { id, organizationId: orgId, siteId },
    });
    if (!entity) {
      throw new NotFoundException('Queue ticket ' + id + ' not found in this site');
    }
    return entity;
  }

  /**
   * Validate that `targetSiteId` is a real site in the org and is NOT the source
   * site (a clone must cross sites). Used by both clone flows so cloning can
   * never escape the org or no-op onto itself.
   */
  private async assertTargetSiteOrFail(
    orgId: string,
    sourceSiteId: string,
    targetSiteId: string,
  ): Promise<void> {
    if (targetSiteId === sourceSiteId) {
      throw new BadRequestException(
        'The target site must be different from the source site',
      );
    }
    const site = await this.sites.findEntityForOrg(orgId, targetSiteId);
    if (!site) {
      throw new BadRequestException(
        'Target site ' + targetSiteId + ' was not found in this organization',
      );
    }
  }

  private async findScreenOrFail(orgId: string, id: string): Promise<Screen> {
    const screen = await this.screenRepo.findOne({ where: { id, organizationId: orgId } });
    if (!screen) {
      throw new NotFoundException('Screen ' + id + ' not found in this organization');
    }
    return screen;
  }

  private assertAppShape(
    source: KioskAppSource,
    appUrl: string | undefined,
    hostedKey: string | undefined,
    designId: string | undefined,
    templateId: string | undefined,
  ): void {
    if (source === KioskAppSource.URL && !appUrl) {
      throw new BadRequestException('appUrl is required when source=url');
    }
    if (source === KioskAppSource.HOSTED && !hostedKey && !appUrl) {
      throw new BadRequestException(
        'hostedKey (or appUrl) is required when source=hosted',
      );
    }
    if (source === KioskAppSource.DESIGN && !designId) {
      throw new BadRequestException('designId is required when source=design');
    }
    if (source === KioskAppSource.TEMPLATE) {
      if (!templateId) {
        throw new BadRequestException('templateId is required when source=template');
      }
      if (!getKioskTemplate(templateId)) {
        throw new BadRequestException('Unknown kiosk template "' + templateId + '"');
      }
    }
  }

  /**
   * Coerce a partial theme DTO into a complete {@link KioskTheme}, filling any
   * absent field from {@link DEFAULT_KIOSK_THEME} so the stored shape (and what
   * the runtime receives) is always whole.
   */
  private normalizeTheme(theme: Partial<KioskTheme> | undefined): KioskTheme {
    if (!theme) return { ...DEFAULT_KIOSK_THEME };
    return {
      logoUrl: theme.logoUrl ?? null,
      primaryColor: theme.primaryColor ?? null,
      accentColor: theme.accentColor ?? null,
      fontFamily: theme.fontFamily ?? null,
      density: theme.density ?? DEFAULT_KIOSK_THEME.density,
      locales: Array.isArray(theme.locales) ? theme.locales : [],
      welcomeHeadline: theme.welcomeHeadline ?? null,
      labels:
        theme.labels && typeof theme.labels === 'object' ? theme.labels : {},
    };
  }

  private toApp(e: KioskAppEntity): KioskApp {
    return {
      id: e.id,
      organizationId: e.organizationId,
      siteId: e.siteId,
      name: e.name,
      source: e.source,
      appUrl: e.appUrl,
      hostedKey: e.hostedKey,
      designId: e.designId,
      templateId: e.templateId,
      theme: e.theme,
      interactive: e.interactive,
      allowForms: e.allowForms,
      requiredCapabilities: e.requiredCapabilities ?? {},
      catalogId: e.catalogId,
      idleTimeoutSec: e.idleTimeoutSec,
      createdAt: e.createdAt.toISOString(),
      updatedAt: e.updatedAt.toISOString(),
    };
  }

  private toCatalog(e: KioskCatalogEntity): KioskCatalog {
    return {
      id: e.id,
      organizationId: e.organizationId,
      siteId: e.siteId,
      name: e.name,
      currency: e.currency,
      source: e.source,
      sections: e.sections ?? [],
      items: e.items ?? [],
      updatedAt: e.updatedAt.toISOString(),
    };
  }

  private toOrder(e: KioskOrderEntity): KioskOrder {
    return {
      id: e.id,
      organizationId: e.organizationId,
      siteId: e.siteId,
      screenId: e.screenId,
      sessionId: e.sessionId,
      status: e.status,
      items: e.items ?? [],
      subtotalMinor: e.subtotalMinor,
      taxMinor: e.taxMinor,
      totalMinor: e.totalMinor,
      currency: e.currency,
      queueNumber: e.queueNumber,
      paymentStatus: e.paymentStatus,
      paymentProvider: e.paymentProvider,
      paymentRef: e.paymentRef,
      note: e.note,
      createdAt: e.createdAt.toISOString(),
      updatedAt: e.updatedAt.toISOString(),
    };
  }

  private toTicket(e: QueueTicketEntity): QueueTicket {
    return {
      id: e.id,
      organizationId: e.organizationId,
      siteId: e.siteId,
      screenId: e.screenId,
      orderId: e.orderId,
      number: e.number,
      label: e.label,
      status: e.status,
      calledAt: e.calledAt ? e.calledAt.toISOString() : null,
      createdAt: e.createdAt.toISOString(),
    };
  }

  private toBoardRow(e: QueueTicketEntity): QueueBoardRow {
    const ticket = e.label ? String(e.number) + ' · ' + e.label : String(e.number);
    return {
      ticket,
      destination:
        e.status === QueueTicketStatus.CALLED ? 'Now serving' : 'Waiting',
      status: e.status,
    };
  }
}
