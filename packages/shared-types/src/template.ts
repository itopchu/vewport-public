import type { DesignData } from './design';

/**
 * Categories for the built-in template gallery.
 * Keep string values uppercase and stable �?" they're persisted to the
 * `design_templates.category` column, indexed, and echoed to clients.
 * NO Postgres ENUMs (Decision #81) �?" enforced at the app layer with a
 * CHECK constraint on the column.
 */
export enum TemplateCategory {
  RETAIL = 'RETAIL',
  OFFICE = 'OFFICE',
  HEALTHCARE = 'HEALTHCARE',
  HOSPITALITY = 'HOSPITALITY',
  EDUCATION = 'EDUCATION',
  EVENTS = 'EVENTS',
  ANNOUNCEMENTS = 'ANNOUNCEMENTS',
  /**
   * P2 — full-bleed EMERGENCY alert layouts. These are the templates the
   * Emergency Alert composer offers when an operator picks "use a template"
   * instead of typing a raw message. Seeded as `isSystem` rows by
   * `1720700000000-AddEmergencyAlerts` (Evacuate / Lockdown / Shelter in place
   * / Severe weather / All clear).
   */
  EMERGENCY = 'EMERGENCY',
}

/** Set form for validation + Object.values() elsewhere. */
export const TEMPLATE_CATEGORIES: readonly TemplateCategory[] = [
  TemplateCategory.RETAIL,
  TemplateCategory.OFFICE,
  TemplateCategory.HEALTHCARE,
  TemplateCategory.HOSPITALITY,
  TemplateCategory.EDUCATION,
  TemplateCategory.EVENTS,
  TemplateCategory.ANNOUNCEMENTS,
  TemplateCategory.EMERGENCY,
] as const;

/**
 * API + DB shape for a single template row.
 *
 * Two flavors coexist in the same table:
 *  - System templates: seeded from `apps/api/scripts/seed-templates.mjs`,
 *    globally visible, `isSystem = true`, `organizationId = null`.
 *  - User templates (Session 6.2): saved from the designer via
 *    "File -> Save as template...", visible only within the owning org,
 *    `isSystem = false`, `organizationId` non-null.
 *
 * `organizationId`:
 *   null  - system template (global catalog)
 *   UUID  - user template owned by that organization
 * `createdByUserId`:
 *   null  - system template OR user template whose author was deleted
 *   UUID  - the member who saved the template
 */
export interface DesignTemplate {
  id: string;
  name: string;
  description: string | null;
  category: TemplateCategory;
  thumbnailUrl: string | null;
  /**
   * Present on single-template reads. The gallery LIST strips it (payload
   * weight) — fetch the template by id when the canvas is needed.
   */
  canvasData?: DesignData;
  width: number;
  height: number;
  isSystem: boolean;
  usageCount: number;
  organizationId?: string | null;
  createdByUserId?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Paginated list response shape. Matches the rest of the API. */
export interface DesignTemplatesListPage {
  data: DesignTemplate[];
  meta: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
}
