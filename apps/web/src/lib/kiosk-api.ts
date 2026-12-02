import type {
  KioskApp,
  KioskAppSource,
  KioskCatalog,
  KioskOrder,
  KioskOrderStatus,
  KioskTheme,
  QueueTicket,
  QueueTicketStatus,
  Screen,
  ScreenCapabilities,
} from '@vewport/shared-types';
import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from './api-client';

export interface CreateKioskAppPayload {
  name: string;
  source: KioskAppSource;
  appUrl?: string;
  hostedKey?: string;
  designId?: string;
  /** First-party template id (source=template). */
  templateId?: string;
  /** Brand/content theme (source=template). */
  theme?: KioskTheme;
  interactive?: boolean;
  allowForms?: boolean;
  requiredCapabilities?: ScreenCapabilities;
  catalogId?: string;
  idleTimeoutSec?: number;
}

export type UpdateKioskAppPayload = Partial<CreateKioskAppPayload>;

/**
 * List a site's Kiosk Apps (newest first). Defaults to the active site;
 * pass `siteId` to read a specific site's apps (sent as an `X-Site-Id` override).
 */
export function listKioskApps(siteId?: string): Promise<KioskApp[]> {
  return apiGet<KioskApp[]>('/kiosk/apps', siteId ? { siteId } : undefined);
}

export function createKioskApp(dto: CreateKioskAppPayload): Promise<KioskApp> {
  return apiPost<KioskApp>('/kiosk/apps', dto);
}

export function updateKioskApp(
  id: string,
  patch: UpdateKioskAppPayload,
): Promise<KioskApp> {
  return apiPatch<KioskApp>(`/kiosk/apps/${id}`, patch);
}

export function deleteKioskApp(id: string): Promise<void> {
  return apiDelete(`/kiosk/apps/${id}`);
}

/**
 * Clone a Kiosk App (and its menu, if any) from the active site into another
 * site in the same org. The active site is the source (sent as the `X-Site-Id`
 * header); `targetSiteId` is the destination. Returns the cloned app.
 */
export function cloneKioskApp(
  id: string,
  targetSiteId: string,
): Promise<KioskApp> {
  return apiPost<KioskApp>(`/kiosk/apps/${id}/clone`, { targetSiteId });
}

/**
 * Bind (or clear) the Kiosk App a screen runs as its interactive overlay. Pass
 * null to clear (plain signage). The server fires `config:updated` so the player
 * picks up / drops the overlay live.
 */
export function bindKioskAppToScreen(
  screenId: string,
  kioskAppId: string | null,
): Promise<Screen> {
  return apiPut<Screen>(`/screens/${screenId}/kiosk-app`, { kioskAppId });
}

// ---- Catalogs (menus) ----

export interface CatalogSectionPayload {
  id?: string;
  name: string;
  position: number;
}

export interface CatalogItemPayload {
  id?: string;
  name: string;
  description?: string;
  /** Price in integer minor units (e.g. cents). */
  priceMinor: number;
  soldOut?: boolean;
  imageUrl?: string;
  sectionId?: string;
}

export interface CreateCatalogPayload {
  name: string;
  /** ISO-4217 currency code. */
  currency: string;
  sections: CatalogSectionPayload[];
  items: CatalogItemPayload[];
}

export type UpdateCatalogPayload = Partial<CreateCatalogPayload>;

export function listKioskCatalogs(): Promise<KioskCatalog[]> {
  return apiGet<KioskCatalog[]>('/kiosk/catalogs');
}

export function createKioskCatalog(
  dto: CreateCatalogPayload,
): Promise<KioskCatalog> {
  return apiPost<KioskCatalog>('/kiosk/catalogs', dto);
}

export function updateKioskCatalog(
  id: string,
  patch: UpdateCatalogPayload,
): Promise<KioskCatalog> {
  return apiPatch<KioskCatalog>(`/kiosk/catalogs/${id}`, patch);
}

export function deleteKioskCatalog(id: string): Promise<void> {
  return apiDelete(`/kiosk/catalogs/${id}`);
}

/**
 * Clone a kiosk catalog (menu) from the active site into another site in the
 * same org. The active site is the source (`X-Site-Id` header); `targetSiteId`
 * is the destination. Returns the cloned catalog.
 */
export function cloneKioskCatalog(
  id: string,
  targetSiteId: string,
): Promise<KioskCatalog> {
  return apiPost<KioskCatalog>(`/kiosk/catalogs/${id}/clone`, { targetSiteId });
}

// ---- Orders (live KDS / CFD feed) ----

export interface ListOrdersParams {
  status?: KioskOrderStatus;
  screenId?: string;
}

function toQueryString(params: Record<string, string | undefined>): string {
  const usp = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) usp.set(key, value);
  }
  const qs = usp.toString();
  return qs ? `?${qs}` : '';
}

/** List orders (live feed), newest first; optionally filtered by status/screen. */
export function listKioskOrders(params: ListOrdersParams = {}): Promise<KioskOrder[]> {
  return apiGet<KioskOrder[]>(
    `/kiosk/orders${toQueryString({ status: params.status, screenId: params.screenId })}`,
  );
}

/** Advance an order's back-of-house status (SUBMITTED→PREPARING→READY→COMPLETED, or CANCELLED). */
export function updateKioskOrderStatus(
  id: string,
  status: KioskOrderStatus,
): Promise<KioskOrder> {
  return apiPatch<KioskOrder>(`/kiosk/orders/${id}/status`, { status });
}

// ---- Queue (the "number terminal") ----

/** Active queue tickets (WAITING/CALLED) WITH ids, for the operator panel. */
export function listKioskQueueTickets(screenId?: string): Promise<QueueTicket[]> {
  return apiGet<QueueTicket[]>(`/kiosk/queue/tickets${toQueryString({ screenId })}`);
}

/** Call the next waiting ticket (org-wide, or scoped to one screen). */
export function callNextQueueTicket(screenId?: string): Promise<QueueTicket> {
  return apiPost<QueueTicket>(
    `/kiosk/queue/call-next${toQueryString({ screenId })}`,
    {},
  );
}

/** Move a specific ticket (called / served / no-show). */
export function updateQueueTicketStatus(
  id: string,
  status: QueueTicketStatus,
): Promise<QueueTicket> {
  return apiPatch<QueueTicket>(`/kiosk/queue/${id}/status`, { status });
}
