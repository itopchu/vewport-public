import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Repository } from 'typeorm';
import {
  KioskAppSource,
  KioskOrderStatus,
  KioskPaymentStatus,
  PaymentProviderKind,
  QueueTicketStatus,
  type PaymentResult,
} from '@vewport/shared-types';
import { Screen } from '../../screens/entities/screen.entity';
import { KioskAppEntity } from '../entities/kiosk-app.entity';
import { KioskCatalogEntity } from '../entities/kiosk-catalog.entity';
import { KioskOrderEntity } from '../entities/kiosk-order.entity';
import { QueueTicketEntity } from '../entities/queue-ticket.entity';
import { KioskService } from '../kiosk.service';
import { SitesService } from '../../sites/sites.service';
import { PaymentProviderRegistry } from '../payment/payment-provider.registry';
import { PosConnectorRegistry } from '../pos/pos-connector.registry';

interface MockRepo {
  findOne: jest.Mock;
  find: jest.Mock;
  create: jest.Mock;
  save: jest.Mock;
  remove: jest.Mock;
  createQueryBuilder: jest.Mock;
}

function mockRepo(): MockRepo {
  return {
    findOne: jest.fn(),
    find: jest.fn(),
    create: jest.fn((x: unknown) => x),
    save: jest.fn(async (x: Record<string, unknown>) => ({
      createdAt: new Date('2026-06-23T00:00:00.000Z'),
      updatedAt: new Date('2026-06-23T00:00:00.000Z'),
      ...x,
    })),
    remove: jest.fn(),
    createQueryBuilder: jest.fn(),
  };
}

const ORG = 'org-1';
const SITE_ID = '33333333-3333-4333-8333-333333333333';
const TARGET_SITE_ID = '44444444-4444-4444-8444-444444444444';
const SCREEN_ID = '11111111-1111-4111-8111-111111111111';
const CATALOG_ID = '22222222-2222-4222-8222-222222222222';
const APP_ID = '55555555-5555-4555-8555-555555555555';

const noopPayment: PaymentResult = {
  status: KioskPaymentStatus.NONE,
  providerRef: null,
};

describe('KioskService', () => {
  let appRepo: MockRepo;
  let catalogRepo: MockRepo;
  let orderRepo: MockRepo;
  let ticketRepo: MockRepo;
  let screenRepo: MockRepo;
  let sites: { findEntityForOrg: jest.Mock };
  let payments: { default: jest.Mock };
  let pos: { default: jest.Mock };
  let service: KioskService;

  beforeEach(() => {
    appRepo = mockRepo();
    catalogRepo = mockRepo();
    orderRepo = mockRepo();
    ticketRepo = mockRepo();
    screenRepo = mockRepo();
    // Default: the target site exists in the org (clone happy-path).
    sites = {
      findEntityForOrg: jest.fn(async () => ({
        id: TARGET_SITE_ID,
        organizationId: ORG,
      })),
    };

    payments = {
      default: jest.fn(() => ({
        kind: PaymentProviderKind.NONE,
        createIntent: jest.fn(async () => noopPayment),
      })),
    };
    pos = {
      default: jest.fn(() => ({
        pushOrder: jest.fn(async () => ({ externalRef: 'vewport:x' })),
      })),
    };

    // Default: queue is empty so the next number is 1.
    ticketRepo.createQueryBuilder.mockReturnValue({
      select: () => ticketRepo.createQueryBuilder(),
      where: () => ticketRepo.createQueryBuilder(),
      andWhere: () => ticketRepo.createQueryBuilder(),
      getRawOne: async () => ({ max: 0 }),
    });

    service = new KioskService(
      appRepo as unknown as Repository<KioskAppEntity>,
      catalogRepo as unknown as Repository<KioskCatalogEntity>,
      orderRepo as unknown as Repository<KioskOrderEntity>,
      ticketRepo as unknown as Repository<QueueTicketEntity>,
      screenRepo as unknown as Repository<Screen>,
      sites as unknown as SitesService,
      payments as unknown as PaymentProviderRegistry,
      pos as unknown as PosConnectorRegistry,
    );
  });

  function withCatalog(): void {
    screenRepo.findOne.mockResolvedValue({
      id: SCREEN_ID,
      organizationId: ORG,
      siteId: SITE_ID,
    });
    catalogRepo.findOne.mockResolvedValue({
      id: CATALOG_ID,
      organizationId: ORG,
      siteId: SITE_ID,
      currency: 'EUR',
      items: [
        { id: 'coffee', name: 'Coffee', priceMinor: 300, currency: 'EUR', soldOut: false },
        { id: 'cake', name: 'Cake', priceMinor: 450, currency: 'EUR', soldOut: true },
      ],
    });
  }

  describe('submitOrder', () => {
    it('prices items server-side from the catalog and issues queue #1', async () => {
      withCatalog();

      const order = await service.submitOrder(ORG, {
        screenId: SCREEN_ID,
        catalogId: CATALOG_ID,
        items: [{ catalogItemId: 'coffee', quantity: 2 }],
      });

      expect(order.items).toHaveLength(1);
      expect(order.items[0].unitPriceMinor).toBe(300); // from catalog, not client
      expect(order.items[0].lineTotalMinor).toBe(600);
      expect(order.subtotalMinor).toBe(600);
      expect(order.totalMinor).toBe(600);
      expect(order.currency).toBe('EUR');
      expect(order.queueNumber).toBe(1);
      expect(order.siteId).toBe(SITE_ID); // derived from the ordering screen
      expect(order.status).toBe(KioskOrderStatus.SUBMITTED);
      expect(order.paymentStatus).toBe(KioskPaymentStatus.NONE);
      expect(order.paymentProvider).toBe(PaymentProviderKind.NONE);
      // A waiting ticket was persisted for the now-serving board.
      expect(ticketRepo.save).toHaveBeenCalledTimes(1);
      expect(ticketRepo.save.mock.calls[0][0]).toMatchObject({
        number: 1,
        siteId: SITE_ID,
        status: QueueTicketStatus.WAITING,
      });
    });

    it('rejects an unknown catalog item', async () => {
      withCatalog();
      await expect(
        service.submitOrder(ORG, {
          screenId: SCREEN_ID,
          catalogId: CATALOG_ID,
          items: [{ catalogItemId: 'ghost', quantity: 1 }],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects a sold-out item', async () => {
      withCatalog();
      await expect(
        service.submitOrder(ORG, {
          screenId: SCREEN_ID,
          catalogId: CATALOG_ID,
          items: [{ catalogItemId: 'cake', quantity: 1 }],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('404s when the screen is not in the org (tenant isolation)', async () => {
      screenRepo.findOne.mockResolvedValue(null);
      await expect(
        service.submitOrder(ORG, {
          screenId: SCREEN_ID,
          catalogId: CATALOG_ID,
          items: [{ catalogItemId: 'coffee', quantity: 1 }],
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('updateOrderStatus', () => {
    it('rejects an illegal transition (submitted → completed)', async () => {
      orderRepo.findOne.mockResolvedValue({
        id: 'o1',
        organizationId: ORG,
        siteId: SITE_ID,
        status: KioskOrderStatus.SUBMITTED,
      });
      await expect(
        service.updateOrderStatus(ORG, SITE_ID, 'o1', KioskOrderStatus.COMPLETED),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('allows a legal transition (submitted → preparing)', async () => {
      orderRepo.findOne.mockResolvedValue({
        id: 'o1',
        organizationId: ORG,
        siteId: SITE_ID,
        status: KioskOrderStatus.SUBMITTED,
        items: [],
        createdAt: new Date('2026-06-23T00:00:00.000Z'),
        updatedAt: new Date('2026-06-23T00:00:00.000Z'),
      });
      const out = await service.updateOrderStatus(
        ORG,
        SITE_ID,
        'o1',
        KioskOrderStatus.PREPARING,
      );
      expect(out.status).toBe(KioskOrderStatus.PREPARING);
    });
  });

  describe('callNext', () => {
    it('404s when no tickets are waiting', async () => {
      ticketRepo.findOne.mockResolvedValue(null);
      await expect(service.callNext(ORG, SITE_ID)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('promotes the oldest waiting ticket to called', async () => {
      ticketRepo.findOne.mockResolvedValue({
        id: 't1',
        organizationId: ORG,
        siteId: SITE_ID,
        screenId: SCREEN_ID,
        orderId: null,
        number: 5,
        label: null,
        status: QueueTicketStatus.WAITING,
        calledAt: null,
        createdAt: new Date('2026-06-23T00:00:00.000Z'),
      });
      const ticket = await service.callNext(ORG, SITE_ID);
      expect(ticket.status).toBe(QueueTicketStatus.CALLED);
      expect(ticket.calledAt).not.toBeNull();
    });
  });

  describe('createApp (template source)', () => {
    it('creates a template app with a default-filled theme', async () => {
      const app = await service.createApp(ORG, SITE_ID, {
        name: 'Café',
        source: KioskAppSource.TEMPLATE,
        templateId: 'quick-serve',
      });
      expect(app.source).toBe(KioskAppSource.TEMPLATE);
      expect(app.siteId).toBe(SITE_ID);
      expect(app.templateId).toBe('quick-serve');
      expect(app.theme).not.toBeNull();
      expect(app.theme?.density).toBe('comfortable');
    });

    it('rejects a template app with no templateId', async () => {
      await expect(
        service.createApp(ORG, SITE_ID, { name: 'x', source: KioskAppSource.TEMPLATE }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects an unknown template id', async () => {
      await expect(
        service.createApp(ORG, SITE_ID, {
          name: 'x',
          source: KioskAppSource.TEMPLATE,
          templateId: 'does-not-exist',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('listTickets', () => {
    it('returns active tickets WITH ids, scoped to org × site (and screen)', async () => {
      ticketRepo.find.mockResolvedValue([
        {
          id: 't1',
          organizationId: ORG,
          siteId: SITE_ID,
          screenId: SCREEN_ID,
          orderId: 'o9',
          number: 3,
          label: null,
          status: QueueTicketStatus.WAITING,
          calledAt: null,
          createdAt: new Date('2026-06-23T00:00:00.000Z'),
        },
      ]);

      const tickets = await service.listTickets(ORG, SITE_ID, SCREEN_ID);

      expect(tickets).toHaveLength(1);
      expect(tickets[0].id).toBe('t1'); // full ticket, not a display-only board row
      expect(tickets[0].status).toBe(QueueTicketStatus.WAITING);
      // Two-level tenant (org × site) + active-status filter applied.
      const where = ticketRepo.find.mock.calls[0][0].where;
      expect(where.organizationId).toBe(ORG);
      expect(where.siteId).toBe(SITE_ID);
      expect(where.screenId).toBe(SCREEN_ID);
    });
  });

  describe('handleInputEvent', () => {
    it('routes order:submit into submitOrder and returns the queue number', async () => {
      withCatalog();
      const screen = {
        id: SCREEN_ID,
        organizationId: ORG,
        siteId: SITE_ID,
      } as Screen;

      const outcome = await service.handleInputEvent(screen, {
        clientTs: '2026-06-23T00:00:00.000Z',
        event: {
          action: 'order:submit',
          data: { catalogId: CATALOG_ID, items: [{ catalogItemId: 'coffee', quantity: 1 }] },
        },
      });

      expect(outcome.queueNumber).toBe(1);
      expect(outcome.orderId).toBeDefined();
      expect(outcome.siteId).toBe(SITE_ID); // gateway fans this into the activity event
      expect(outcome.summary).toContain('#1');
    });

    it('rejects malformed order:submit data', async () => {
      const screen = {
        id: SCREEN_ID,
        organizationId: ORG,
        siteId: SITE_ID,
      } as Screen;
      await expect(
        service.handleInputEvent(screen, {
          clientTs: '2026-06-23T00:00:00.000Z',
          event: { action: 'order:submit', data: { items: [] } },
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('summarizes a non-order interaction without touching the order repo', async () => {
      const screen = {
        id: SCREEN_ID,
        organizationId: ORG,
        siteId: SITE_ID,
      } as Screen;
      const outcome = await service.handleInputEvent(screen, {
        clientTs: '2026-06-23T00:00:00.000Z',
        event: { action: 'tap', sourceId: 'menu-btn' },
      });
      expect(outcome.summary).toContain('menu-btn');
      expect(outcome.siteId).toBe(SITE_ID);
      expect(orderRepo.save).not.toHaveBeenCalled();
    });
  });

  describe('cloneCatalog', () => {
    it('copies name/currency/sections/items into a NEW catalog in the target site', async () => {
      catalogRepo.findOne.mockResolvedValue({
        id: CATALOG_ID,
        organizationId: ORG,
        siteId: SITE_ID,
        name: 'Drinks',
        currency: 'EUR',
        source: 'manual',
        sections: [{ id: 's1', name: 'Hot', position: 0 }],
        items: [
          { id: 'coffee', name: 'Coffee', priceMinor: 300, currency: 'EUR', soldOut: false },
        ],
      });

      const clone = await service.cloneCatalog(ORG, SITE_ID, CATALOG_ID, TARGET_SITE_ID);

      expect(clone.id).not.toBe(CATALOG_ID); // brand-new id
      expect(clone.siteId).toBe(TARGET_SITE_ID);
      expect(clone.name).toBe('Drinks');
      expect(clone.currency).toBe('EUR');
      expect(clone.items).toHaveLength(1);
      expect(clone.items[0].name).toBe('Coffee');
      expect(clone.sections).toHaveLength(1);
      expect(sites.findEntityForOrg).toHaveBeenCalledWith(ORG, TARGET_SITE_ID);
    });

    it('404s when the source catalog is not in the source site', async () => {
      catalogRepo.findOne.mockResolvedValue(null);
      await expect(
        service.cloneCatalog(ORG, SITE_ID, CATALOG_ID, TARGET_SITE_ID),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('BadRequest when the target site is not in the org', async () => {
      catalogRepo.findOne.mockResolvedValue({
        id: CATALOG_ID,
        organizationId: ORG,
        siteId: SITE_ID,
        name: 'Drinks',
        currency: 'EUR',
        source: 'manual',
        sections: [],
        items: [],
      });
      sites.findEntityForOrg.mockResolvedValue(null);
      await expect(
        service.cloneCatalog(ORG, SITE_ID, CATALOG_ID, TARGET_SITE_ID),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('BadRequest when the target site equals the source site', async () => {
      catalogRepo.findOne.mockResolvedValue({
        id: CATALOG_ID,
        organizationId: ORG,
        siteId: SITE_ID,
        name: 'Drinks',
        currency: 'EUR',
        source: 'manual',
        sections: [],
        items: [],
      });
      await expect(
        service.cloneCatalog(ORG, SITE_ID, CATALOG_ID, SITE_ID),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('cloneApp', () => {
    it('copies all fields into a NEW app in the target site (no catalog)', async () => {
      appRepo.findOne.mockResolvedValue({
        id: APP_ID,
        organizationId: ORG,
        siteId: SITE_ID,
        name: 'Self-order',
        source: KioskAppSource.URL,
        appUrl: 'https://order.example',
        hostedKey: null,
        designId: null,
        templateId: null,
        theme: null,
        interactive: true,
        allowForms: false,
        requiredCapabilities: {},
        catalogId: null,
        idleTimeoutSec: 45,
      });

      const clone = await service.cloneApp(ORG, SITE_ID, APP_ID, TARGET_SITE_ID);

      expect(clone.id).not.toBe(APP_ID);
      expect(clone.siteId).toBe(TARGET_SITE_ID);
      expect(clone.name).toBe('Self-order');
      expect(clone.appUrl).toBe('https://order.example');
      expect(clone.idleTimeoutSec).toBe(45);
      expect(clone.catalogId).toBeNull();
      // No catalog → catalog repo never touched.
      expect(catalogRepo.save).not.toHaveBeenCalled();
    });

    it('also clones the source app’s catalog and re-points the clone at it', async () => {
      appRepo.findOne.mockResolvedValue({
        id: APP_ID,
        organizationId: ORG,
        siteId: SITE_ID,
        name: 'Café kiosk',
        source: KioskAppSource.TEMPLATE,
        appUrl: null,
        hostedKey: null,
        designId: null,
        templateId: 'quick-serve',
        theme: null,
        interactive: true,
        allowForms: false,
        requiredCapabilities: {},
        catalogId: CATALOG_ID,
        idleTimeoutSec: 60,
      });
      catalogRepo.findOne.mockResolvedValue({
        id: CATALOG_ID,
        organizationId: ORG,
        siteId: SITE_ID,
        name: 'Café menu',
        currency: 'EUR',
        source: 'manual',
        sections: [],
        items: [{ id: 'latte', name: 'Latte', priceMinor: 350, currency: 'EUR', soldOut: false }],
      });

      const clone = await service.cloneApp(ORG, SITE_ID, APP_ID, TARGET_SITE_ID);

      expect(clone.siteId).toBe(TARGET_SITE_ID);
      // The clone points at a NEW catalog (not the source one) living in the target site.
      expect(clone.catalogId).not.toBeNull();
      expect(clone.catalogId).not.toBe(CATALOG_ID);
      const savedCatalog = catalogRepo.save.mock.calls[0][0];
      expect(savedCatalog.siteId).toBe(TARGET_SITE_ID);
      expect(savedCatalog.id).toBe(clone.catalogId);
    });

    it('404s when the source app is not in the source site', async () => {
      appRepo.findOne.mockResolvedValue(null);
      await expect(
        service.cloneApp(ORG, SITE_ID, APP_ID, TARGET_SITE_ID),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('BadRequest when the target site is not in the org', async () => {
      appRepo.findOne.mockResolvedValue({
        id: APP_ID,
        organizationId: ORG,
        siteId: SITE_ID,
        name: 'Self-order',
        source: KioskAppSource.URL,
        appUrl: 'https://order.example',
        hostedKey: null,
        designId: null,
        templateId: null,
        theme: null,
        interactive: true,
        allowForms: false,
        requiredCapabilities: {},
        catalogId: null,
        idleTimeoutSec: 60,
      });
      sites.findEntityForOrg.mockResolvedValue(null);
      await expect(
        service.cloneApp(ORG, SITE_ID, APP_ID, TARGET_SITE_ID),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
