import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * P2 — Emergency Alert (vertical unlock: education / healthcare / government).
 *
 * Three additive, idempotent, reversible pieces:
 *
 *  1. `alert_broadcasts` — one row per org-level broadcast, with the content
 *     BAKED at fire time (`content_design` jsonb DesignData for a template /
 *     message alert, or `content_url` for a URL alert) so editing the source
 *     template later never mutates a live alert. CHECK constraints keep the
 *     string-typed enums valid (no Postgres ENUMs — Decision #81).
 *
 *  2. `screens.emergency_override_alert_id` — the per-screen pointer the
 *     resolver reads (priority 0) to deliver the baked alert content as a
 *     `design` / `livestream` payload. FK `ON DELETE SET NULL`: deleting an
 *     alert drops the takeover and the resolver restores the underlying
 *     content (the override sits outside the content mutex).
 *
 *  3. `EMERGENCY` template category + five seeded full-bleed system alert
 *     layouts (Evacuate / Lockdown / Shelter in place / Severe weather /
 *     All clear) so the composer offers a one-click takeover. Mirrors the
 *     SeedSystemTemplates check-then-insert pattern (keyed on name+category,
 *     re-runs are a strict no-op).
 */

const CANVAS_W = 1920;
const CANVAS_H = 1080;
const DESIGN_DATA_VERSION = 1;
const DESIGN_ENGINE_VERSION = '0.1.0';

interface FabricObjectData {
  id: string;
  layerName: string;
  elementType: string;
  layerVisible: boolean;
  layerLocked: boolean;
}

interface FabricObject {
  type: 'rect' | 'textbox';
  left: number;
  top: number;
  width: number;
  height: number;
  scaleX: number;
  scaleY: number;
  angle: number;
  fill: string;
  opacity: number;
  originX: 'left';
  originY: 'top';
  text?: string;
  fontFamily?: string;
  fontSize?: number;
  fontWeight?: string;
  textAlign?: string;
  lineHeight?: number;
  data: FabricObjectData;
}

interface LayerConfigEntry {
  id: string;
  name: string;
  type: 'text' | 'shape';
  visible: boolean;
  locked: boolean;
}

interface DesignDataPayload {
  version: number;
  width: number;
  height: number;
  backgroundColor: string;
  canvasJSON: {
    version: string;
    background: string;
    backgroundColor: string;
    objects: FabricObject[];
  };
  layerConfig: LayerConfigEntry[];
  animationConfig: Record<string, never>;
  metadata: { lastModified: string; engineVersion: string };
}

function makeRect(args: {
  id: string;
  name: string;
  left: number;
  top: number;
  width: number;
  height: number;
  fill: string;
}): FabricObject {
  return {
    type: 'rect',
    left: args.left,
    top: args.top,
    width: args.width,
    height: args.height,
    scaleX: 1,
    scaleY: 1,
    angle: 0,
    fill: args.fill,
    opacity: 1,
    originX: 'left',
    originY: 'top',
    data: {
      id: args.id,
      layerName: args.name,
      elementType: 'rect',
      layerVisible: true,
      layerLocked: false,
    },
  };
}

function makeText(args: {
  id: string;
  name: string;
  left: number;
  top: number;
  width: number;
  height: number;
  text: string;
  fontSize: number;
  fontWeight?: string;
  fill?: string;
  textAlign?: string;
}): FabricObject {
  return {
    type: 'textbox',
    left: args.left,
    top: args.top,
    width: args.width,
    height: args.height,
    scaleX: 1,
    scaleY: 1,
    angle: 0,
    fill: args.fill ?? '#FFFFFF',
    opacity: 1,
    originX: 'left',
    originY: 'top',
    text: args.text,
    fontFamily: 'Inter, system-ui, sans-serif',
    fontSize: args.fontSize,
    fontWeight: args.fontWeight ?? '700',
    textAlign: args.textAlign ?? 'center',
    lineHeight: 1.2,
    data: {
      id: args.id,
      layerName: args.name,
      elementType: 'text',
      layerVisible: true,
      layerLocked: false,
    },
  };
}

function buildDesignData(
  backgroundColor: string,
  objects: FabricObject[],
): DesignDataPayload {
  const layerConfig: LayerConfigEntry[] = objects.map((o) => ({
    id: o.data.id,
    name: o.data.layerName,
    type: o.type === 'textbox' ? 'text' : 'shape',
    visible: true,
    locked: false,
  }));
  return {
    version: DESIGN_DATA_VERSION,
    width: CANVAS_W,
    height: CANVAS_H,
    backgroundColor,
    canvasJSON: {
      version: '6.0.0',
      // Embed the page colour under BOTH keys, as defence in depth (see
      // SeedSystemTemplates): `background` is the only key Fabric v6
      // loadFromJSON reads into canvas.backgroundColor; `backgroundColor` is
      // the DOM player's render.ts fallback.
      background: backgroundColor,
      backgroundColor,
      objects,
    },
    layerConfig,
    animationConfig: {},
    metadata: {
      lastModified: new Date().toISOString(),
      engineVersion: DESIGN_ENGINE_VERSION,
    },
  };
}

interface AlertTemplateDef {
  name: string;
  description: string;
  bg: string;
  band: string;
  eyebrow: string;
  eyebrowFill: string;
  title: string;
  body: string;
}

const ALERT_TEMPLATES: AlertTemplateDef[] = [
  {
    name: 'Evacuate Now',
    description: 'Full-bleed evacuation takeover.',
    bg: '#7F1D1D',
    band: '#FECACA',
    eyebrow: 'EVACUATE NOW',
    eyebrowFill: '#7F1D1D',
    title: 'Leave the building immediately',
    body: 'Use the nearest exit. Do not use the elevators. Proceed to your assembly point and await staff.',
  },
  {
    name: 'Lockdown',
    description: 'Full-bleed lockdown takeover.',
    bg: '#450A0A',
    band: '#DC2626',
    eyebrow: 'LOCKDOWN',
    eyebrowFill: '#FFFFFF',
    title: 'Lockdown in effect',
    body: 'Move out of sight and away from doors. Lock or barricade. Silence devices. Wait for an all-clear from staff.',
  },
  {
    name: 'Shelter in Place',
    description: 'Full-bleed shelter-in-place takeover.',
    bg: '#78350F',
    band: '#F59E0B',
    eyebrow: 'SHELTER IN PLACE',
    eyebrowFill: '#111827',
    title: 'Shelter in place now',
    body: 'Move indoors, away from windows and exterior doors. Remain calm and await further instructions.',
  },
  {
    name: 'Severe Weather',
    description: 'Full-bleed severe-weather warning takeover.',
    bg: '#0C4A6E',
    band: '#38BDF8',
    eyebrow: 'SEVERE WEATHER WARNING',
    eyebrowFill: '#082F49',
    title: 'Take shelter immediately',
    body: 'Move to the lowest interior floor, away from windows. Monitor official channels for the all-clear.',
  },
  {
    name: 'All Clear',
    description: 'Full-bleed all-clear / resume-normal takeover.',
    bg: '#064E3B',
    band: '#10B981',
    eyebrow: 'ALL CLEAR',
    eyebrowFill: '#052E2B',
    title: 'It is safe to resume',
    body: 'The emergency is over. Normal activity may continue. Thank you for your cooperation.',
  },
];

function slugFor(name: string): string {
  return (
    'emergency-' +
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '')
  );
}

function buildAlertCanvas(def: AlertTemplateDef): DesignDataPayload {
  const slug = slugFor(def.name);
  return buildDesignData(def.bg, [
    makeRect({
      id: slug + '-band',
      name: 'Alert band',
      left: 0,
      top: 0,
      width: 1920,
      height: 200,
      fill: def.band,
    }),
    makeText({
      id: slug + '-eyebrow',
      name: 'Eyebrow',
      left: 0,
      top: 56,
      width: 1920,
      height: 100,
      text: def.eyebrow,
      fontSize: 84,
      fontWeight: '900',
      fill: def.eyebrowFill,
      textAlign: 'center',
    }),
    makeText({
      id: slug + '-title',
      name: 'Title',
      left: 120,
      top: 360,
      width: 1680,
      height: 220,
      text: def.title,
      fontSize: 104,
      fontWeight: '800',
      fill: '#FFFFFF',
      textAlign: 'center',
    }),
    makeText({
      id: slug + '-body',
      name: 'Body',
      left: 200,
      top: 680,
      width: 1520,
      height: 240,
      text: def.body,
      fontSize: 52,
      fontWeight: '500',
      fill: '#F8FAFC',
      textAlign: 'center',
    }),
  ]);
}

const ALERT_CATEGORIES_NEW = `'RETAIL','OFFICE','HEALTHCARE','HOSPITALITY','EDUCATION','EVENTS','ANNOUNCEMENTS','EMERGENCY'`;
const ALERT_CATEGORIES_OLD = `'RETAIL','OFFICE','HEALTHCARE','HOSPITALITY','EDUCATION','EVENTS','ANNOUNCEMENTS'`;

export class AddEmergencyAlerts1720700000000 implements MigrationInterface {
  name = 'AddEmergencyAlerts1720700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. alert_broadcasts ------------------------------------------------------
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "alert_broadcasts" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "organization_id" uuid NOT NULL,
        "scope" varchar(16) NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'active',
        "source" varchar(16) NOT NULL DEFAULT 'manual',
        "content_kind" varchar(16) NOT NULL,
        "content_design" jsonb,
        "content_url" varchar(2048),
        "content_label" varchar(255) NOT NULL,
        "severity" varchar(16),
        "message" text,
        "source_template_id" uuid,
        "target_group_ids" jsonb,
        "target_screen_ids" jsonb,
        "screen_count" integer NOT NULL DEFAULT 0,
        "duration_sec" integer NOT NULL,
        "auto_restore" boolean NOT NULL DEFAULT true,
        "expiry_job_id" varchar(128),
        "started_at" timestamptz NOT NULL DEFAULT now(),
        "expires_at" timestamptz,
        "cleared_at" timestamptz,
        "created_by_user_id" uuid,
        "created_by_label" varchar(255),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "FK_alert_broadcasts_org" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE,
        CONSTRAINT "CHK_alert_broadcasts_scope"
          CHECK ("scope" IN ('all','groups','screens')),
        CONSTRAINT "CHK_alert_broadcasts_status"
          CHECK ("status" IN ('active','cleared','expired')),
        CONSTRAINT "CHK_alert_broadcasts_source"
          CHECK ("source" IN ('manual','cap')),
        CONSTRAINT "CHK_alert_broadcasts_content_kind"
          CHECK ("content_kind" IN ('design','url')),
        CONSTRAINT "CHK_alert_broadcasts_severity"
          CHECK ("severity" IS NULL OR "severity" IN ('info','warning','critical')),
        CONSTRAINT "CHK_alert_broadcasts_duration"
          CHECK ("duration_sec" BETWEEN 10 AND 86400)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_alert_broadcasts_org_status" ` +
        `ON "alert_broadcasts" ("organization_id", "status")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_alert_broadcasts_org_created_at" ` +
        `ON "alert_broadcasts" ("organization_id", "created_at")`,
    );

    // 2. screens.emergency_override_alert_id ----------------------------------
    await queryRunner.query(
      `ALTER TABLE "screens" ` +
        `ADD COLUMN IF NOT EXISTS "emergency_override_alert_id" uuid`,
    );
    // ADD CONSTRAINT has no IF NOT EXISTS — guard with a catalog check.
    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'FK_screens_emergency_override_alert'
        ) THEN
          ALTER TABLE "screens"
            ADD CONSTRAINT "FK_screens_emergency_override_alert"
            FOREIGN KEY ("emergency_override_alert_id")
            REFERENCES "alert_broadcasts"("id") ON DELETE SET NULL;
        END IF;
      END $$;
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_screens_emergency_override_alert_id" ` +
        `ON "screens" ("emergency_override_alert_id")`,
    );

    // 3. EMERGENCY template category + seeded alert layouts -------------------
    await queryRunner.query(
      `ALTER TABLE "design_templates" ` +
        `DROP CONSTRAINT IF EXISTS "CHK_design_templates_category"`,
    );
    await queryRunner.query(
      `ALTER TABLE "design_templates" ` +
        `ADD CONSTRAINT "CHK_design_templates_category" ` +
        `CHECK ("category" IN (${ALERT_CATEGORIES_NEW}))`,
    );

    for (const def of ALERT_TEMPLATES) {
      const existing: Array<{ id: string }> = await queryRunner.query(
        `SELECT "id" FROM "design_templates"
          WHERE "name" = $1 AND "category" = 'EMERGENCY' AND "is_system" = true
          LIMIT 1`,
        [def.name],
      );
      if (existing.length > 0) {
        continue;
      }
      const canvasData = buildAlertCanvas(def);
      await queryRunner.query(
        `INSERT INTO "design_templates"
            ("name", "description", "category", "thumbnail_url", "canvas_data",
             "width", "height", "is_system", "usage_count")
          VALUES ($1, $2, 'EMERGENCY', NULL, $3::jsonb, $4, $5, true, 0)`,
        [def.name, def.description, JSON.stringify(canvasData), CANVAS_W, CANVAS_H],
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Remove the seeded EMERGENCY system templates first so the category CHECK
    // can be reverted without a constraint violation.
    for (const def of ALERT_TEMPLATES) {
      await queryRunner.query(
        `DELETE FROM "design_templates"
          WHERE "name" = $1 AND "category" = 'EMERGENCY'
            AND "is_system" = true AND "organization_id" IS NULL`,
        [def.name],
      );
    }
    await queryRunner.query(
      `ALTER TABLE "design_templates" ` +
        `DROP CONSTRAINT IF EXISTS "CHK_design_templates_category"`,
    );
    await queryRunner.query(
      `ALTER TABLE "design_templates" ` +
        `ADD CONSTRAINT "CHK_design_templates_category" ` +
        `CHECK ("category" IN (${ALERT_CATEGORIES_OLD}))`,
    );

    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_screens_emergency_override_alert_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "screens" ` +
        `DROP CONSTRAINT IF EXISTS "FK_screens_emergency_override_alert"`,
    );
    await queryRunner.query(
      `ALTER TABLE "screens" ` +
        `DROP COLUMN IF EXISTS "emergency_override_alert_id"`,
    );

    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_alert_broadcasts_org_created_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_alert_broadcasts_org_status"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "alert_broadcasts"`);
  }
}
