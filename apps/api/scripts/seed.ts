import 'reflect-metadata';
import * as bcrypt from 'bcryptjs';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Queue } from 'bullmq';
import type { RedisOptions } from 'ioredis';
import sharp from 'sharp';
import {
  CompositionStatus,
  DESIGN_DATA_VERSION,
  DESIGN_ENGINE_VERSION,
  DesignStatus,
  ElementType,
  MediaAssetStatus,
  MediaType,
  OrgPlan,
  OrgRole,
  ScheduleContentType,
  ScheduleRecurrence,
  ScheduleTargetType,
  ScreenOrientation,
  ScreenStatus,
  SystemRole,
  TemplateCategory,
  TransitionType,
  type DesignData,
  type PlaylistDefaults,
} from '@vewport/shared-types';
import { AppDataSource } from '../src/config/data-source';
import { User } from '../src/modules/users/entities/user.entity';
import {
  Organization,
  OrganizationLimits,
} from '../src/modules/organizations/entities/organization.entity';
import { Membership } from '../src/modules/organizations/entities/membership.entity';
import { Design } from '../src/modules/designs/entities/design.entity';
import { Screen } from '../src/modules/screens/entities/screen.entity';
import { ScreenGroup } from '../src/modules/screen-groups/entities/screen-group.entity';
import { ScreenGroupMember } from '../src/modules/screen-groups/entities/screen-group-member.entity';
import { Playlist } from '../src/modules/playlists/entities/playlist.entity';
import { PlaylistItem } from '../src/modules/playlists/entities/playlist-item.entity';
import { Composition } from '../src/modules/compositions/entities/composition.entity';
import { Schedule } from '../src/modules/schedules/entities/schedule.entity';
import { Template } from '../src/modules/templates/entities/template.entity';
import { MediaAsset } from '../src/modules/media/entities/media-asset.entity';
import { MEDIA_QUEUE, type MediaJobData } from '../src/workers/media.constants';

const DEMO_DESIGN_ID = '00000000-0000-4000-8000-000000000000';
const DEMO_DESIGN_NAME = 'Demo Design';
const DEMO_CANVAS_WIDTH = 1920;
const DEMO_CANVAS_HEIGHT = 1080;

function buildDemoCanvas(): DesignData {
  const now = new Date().toISOString();
  return {
    version: DESIGN_DATA_VERSION,
    width: DEMO_CANVAS_WIDTH,
    height: DEMO_CANVAS_HEIGHT,
    backgroundColor: '#0B0B10',
    canvasJSON: {
      version: '6.0.0',
      objects: [
        {
          type: 'rect',
          left: 0,
          top: 0,
          width: 1920,
          height: 180,
          scaleX: 1,
          scaleY: 1,
          angle: 0,
          fill: '#4F46E5',
          opacity: 1,
          originX: 'left',
          originY: 'top',
          data: {
            id: 'demo-rect-hero',
            layerName: 'Hero band',
            elementType: 'rect',
            layerVisible: true,
            layerLocked: false,
          },
        },
        {
          type: 'textbox',
          left: 120,
          top: 40,
          width: 1200,
          height: 100,
          scaleX: 1,
          scaleY: 1,
          angle: 0,
          fill: '#FFFFFF',
          opacity: 1,
          originX: 'left',
          originY: 'top',
          text: 'Welcome to Vewport',
          fontFamily: 'Inter, system-ui, sans-serif',
          fontSize: 72,
          fontWeight: '700',
          textAlign: 'left',
          lineHeight: 1.15,
          data: {
            id: 'demo-text-headline',
            layerName: 'Headline',
            elementType: 'text',
            layerVisible: true,
            layerLocked: false,
          },
        },
        {
          type: 'ellipse',
          left: 1580,
          top: 760,
          width: 240,
          height: 240,
          rx: 120,
          ry: 120,
          scaleX: 1,
          scaleY: 1,
          angle: 0,
          fill: '#10B981',
          opacity: 0.9,
          originX: 'left',
          originY: 'top',
          data: {
            id: 'demo-ellipse-accent',
            layerName: 'Accent',
            elementType: 'ellipse',
            layerVisible: true,
            layerLocked: false,
          },
        },
        {
          type: 'textbox',
          left: 120,
          top: 900,
          width: 1200,
          height: 60,
          scaleX: 1,
          scaleY: 1,
          angle: 0,
          fill: '#A1A1AA',
          opacity: 1,
          originX: 'left',
          originY: 'top',
          text: 'Your screens, live in seconds.',
          fontFamily: 'Inter, system-ui, sans-serif',
          fontSize: 36,
          fontWeight: '500',
          textAlign: 'left',
          lineHeight: 1.2,
          data: {
            id: 'demo-text-subhead',
            layerName: 'Subheadline',
            elementType: 'text',
            layerVisible: true,
            layerLocked: false,
          },
        },
      ],
    },
    layerConfig: [
      { id: 'demo-rect-hero', type: ElementType.SHAPE, name: 'Hero band', visible: true, locked: false },
      { id: 'demo-text-headline', type: ElementType.TEXT, name: 'Headline', visible: true, locked: false },
      { id: 'demo-ellipse-accent', type: ElementType.SHAPE, name: 'Accent', visible: true, locked: false },
      { id: 'demo-text-subhead', type: ElementType.TEXT, name: 'Subheadline', visible: true, locked: false },
    ],
    animationConfig: {},
    animations: null,
    metadata: {
      lastModified: now,
      engineVersion: DESIGN_ENGINE_VERSION,
    },
  };
}

const BCRYPT_ROUNDS = 12;

const PLAN_LIMITS: Record<OrgPlan, OrganizationLimits> = {
  [OrgPlan.FREE]: {
    maxScreens: 1,
    maxStorage: 500,
    maxDesigns: 5,
    maxPreviewRecordings: 5,
  },
  [OrgPlan.STARTER]: {
    maxScreens: 5,
    maxStorage: 5_000,
    maxDesigns: 50,
    maxPreviewRecordings: 50,
  },
  [OrgPlan.PROFESSIONAL]: {
    maxScreens: 25,
    maxStorage: 25_000,
    maxDesigns: Number.MAX_SAFE_INTEGER,
    maxPreviewRecordings: 50,
  },
  [OrgPlan.BUSINESS]: {
    maxScreens: 100,
    maxStorage: 100_000,
    maxDesigns: Number.MAX_SAFE_INTEGER,
    maxPreviewRecordings: Number.MAX_SAFE_INTEGER,
  },
  [OrgPlan.ENTERPRISE]: {
    maxScreens: Number.MAX_SAFE_INTEGER,
    maxStorage: Number.MAX_SAFE_INTEGER,
    maxDesigns: Number.MAX_SAFE_INTEGER,
    maxPreviewRecordings: Number.MAX_SAFE_INTEGER,
  },
};

interface SeedConfig {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  orgName: string;
}

function readConfig(): SeedConfig {
  const email = (process.env.SEED_EMAIL ?? 'demo@vewport.local').toLowerCase().trim();
  const password = process.env.SEED_PASSWORD ?? 'DemoPass1234!';
  const firstName = process.env.SEED_FIRST_NAME ?? 'Demo';
  const lastName = process.env.SEED_LAST_NAME ?? 'User';
  const orgName = process.env.SEED_ORG_NAME ?? 'Demo Co';

  if (!email.includes('@')) {
    throw new Error(`SEED_EMAIL "${email}" is not a valid email address`);
  }
  if (password.length === 0) {
    throw new Error('SEED_PASSWORD must not be empty');
  }
  return { email, password, firstName, lastName, orgName };
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

async function allocateSlug(
  orgRepo: import('typeorm').Repository<Organization>,
  preferred: string,
): Promise<string> {
  const base = slugify(preferred) || 'org';
  let candidate = base;
  let suffix = 1;
  while (await orgRepo.exists({ where: { slug: candidate } })) {
    suffix += 1;
    candidate = `${base}-${suffix}`;
    if (suffix > 1000) {
      throw new Error(`Could not allocate organization slug from "${preferred}"`);
    }
  }
  return candidate;
}


// ============================================================
// Demo content helpers (--clean / SEED_CLEAN=1 / SEED_DEMO=1)
// ============================================================

interface DemoOptions {
  clean: boolean;
  demo: boolean;
}

function readDemoOptions(): DemoOptions {
  const argv = process.argv.slice(2);
  const has = (flag: string): boolean => argv.includes(flag);
  const clean = has('--clean') || process.env.SEED_CLEAN === '1';
  const demo = has('--demo') || process.env.SEED_DEMO === '1' || clean;
  return { clean, demo };
}

/**
 * Truncate org-scoped content tables for the demo org (CASCADE).
 *
 * Order matters - leaves first. We do NOT touch:
 *   organizations, users, memberships, refresh_tokens, billing_events,
 *   api_keys, invitations  (account-level + auth-sensitive).
 *
 * The "Demo Design" sentinel row (DEMO_DESIGN_ID) is also wiped here; the
 * existing seed flow recreates it before this function returns to keep the
 * E2E suite happy.
 */
async function cleanDemoOrg(orgId: string): Promise<void> {
  const dataSource = AppDataSource;
  // Order is dependency-leaves-first. CASCADE picks up children, but doing
  // the explicit order keeps the diagnostic log readable when something
  // unexpected blocks a delete.
  const ops: Array<{ label: string; sql: string; params: unknown[] }> = [
    {
      label: 'play_events',
      sql: 'DELETE FROM play_events WHERE organization_id = $1',
      params: [orgId],
    },
    {
      label: 'screen_heartbeats',
      sql:
        'DELETE FROM screen_heartbeats WHERE screen_id IN ' +
        '(SELECT id FROM screens WHERE organization_id = $1)',
      params: [orgId],
    },
    {
      label: 'recording_share_tokens',
      sql:
        'DELETE FROM recording_share_tokens WHERE recording_id IN ' +
        '(SELECT id FROM live_preview_recordings WHERE organization_id = $1)',
      params: [orgId],
    },
    {
      label: 'live_preview_recordings',
      sql: 'DELETE FROM live_preview_recordings WHERE organization_id = $1',
      params: [orgId],
    },
    {
      label: 'playlist_items',
      sql:
        'DELETE FROM playlist_items WHERE playlist_id IN ' +
        '(SELECT id FROM playlists WHERE organization_id = $1)',
      params: [orgId],
    },
    {
      // After playlist_items (composition_id FK RESTRICT). The
      // composition_design_refs rows cascade-delete with the composition.
      label: 'compositions',
      sql: 'DELETE FROM compositions WHERE organization_id = $1',
      params: [orgId],
    },
    {
      label: 'schedules',
      sql: 'DELETE FROM schedules WHERE organization_id = $1',
      params: [orgId],
    },
    {
      label: 'playlists',
      sql: 'DELETE FROM playlists WHERE organization_id = $1',
      params: [orgId],
    },
    {
      label: 'design_versions',
      sql:
        'DELETE FROM design_versions WHERE design_id IN ' +
        '(SELECT id FROM designs WHERE organization_id = $1)',
      params: [orgId],
    },
    // Org-scoped user templates only - system templates (organization_id IS
    // NULL) are the global catalog and must survive the clean.
    {
      label: 'design_templates (org-scoped)',
      sql:
        'DELETE FROM design_templates ' +
        'WHERE organization_id = $1 AND is_system = false',
      params: [orgId],
    },
    {
      label: 'designs',
      sql: 'DELETE FROM designs WHERE organization_id = $1',
      params: [orgId],
    },
    {
      label: 'media_assets',
      sql: 'DELETE FROM media_assets WHERE organization_id = $1',
      params: [orgId],
    },
    {
      label: 'screen_group_members',
      sql:
        'DELETE FROM screen_group_members WHERE group_id IN ' +
        '(SELECT id FROM screen_groups WHERE organization_id = $1)',
      params: [orgId],
    },
    {
      label: 'screen_groups',
      sql: 'DELETE FROM screen_groups WHERE organization_id = $1',
      params: [orgId],
    },
    {
      label: 'screens',
      sql: 'DELETE FROM screens WHERE organization_id = $1',
      params: [orgId],
    },
  ];
  for (const op of ops) {
    try {
      const result = (await dataSource.query(op.sql, op.params)) as unknown;
      // Postgres returns the deleted row count via the affected-rows tuple in
      // TypeORM; we only need a stable log line, so just note the table name.
      void result;
      console.log(`[seed:clean] ${op.label.padEnd(30)} -> wiped`);
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      // A missing table is non-fatal - migrations may not have run yet for
      // some tables across older environments. Log + continue.
      if (msg.toLowerCase().includes('does not exist')) {
        console.log(`[seed:clean] ${op.label.padEnd(30)} -> skipped (table missing)`);
        continue;
      }
      throw error;
    }
  }
}

interface ScreenSpec {
  name: string;
  orientation: ScreenOrientation;
  resolutionW: number;
  resolutionH: number;
  status: ScreenStatus;
  group?: 'front' | 'back';
}

const DEMO_SCREENS: ScreenSpec[] = [
  { name: 'Lobby Display',         orientation: ScreenOrientation.LANDSCAPE, resolutionW: 1920, resolutionH: 1080, status: ScreenStatus.ONLINE,  group: 'front' },
  { name: 'Reception',             orientation: ScreenOrientation.LANDSCAPE, resolutionW: 1920, resolutionH: 1080, status: ScreenStatus.ONLINE,  group: 'front' },
  { name: 'Cafeteria North',       orientation: ScreenOrientation.LANDSCAPE, resolutionW: 3840, resolutionH: 2160, status: ScreenStatus.OFFLINE, group: 'front' },
  { name: 'Conference Room A',     orientation: ScreenOrientation.LANDSCAPE, resolutionW: 1920, resolutionH: 1080, status: ScreenStatus.ONLINE,  group: 'front' },
  { name: 'Cafe Menu',             orientation: ScreenOrientation.PORTRAIT,  resolutionW: 1080, resolutionH: 1920, status: ScreenStatus.ONLINE,  group: 'front' },
  { name: 'Window LED',            orientation: ScreenOrientation.PORTRAIT,  resolutionW: 1080, resolutionH: 1920, status: ScreenStatus.ERROR,   group: 'front' },
  { name: 'Shop Floor 1',          orientation: ScreenOrientation.LANDSCAPE, resolutionW: 1920, resolutionH: 1080, status: ScreenStatus.ONLINE,  group: 'back'  },
  { name: 'Shop Floor 2',          orientation: ScreenOrientation.LANDSCAPE, resolutionW: 1920, resolutionH: 1080, status: ScreenStatus.OFFLINE, group: 'back'  },
  { name: 'Production Line',       orientation: ScreenOrientation.LANDSCAPE, resolutionW: 1920, resolutionH: 1080, status: ScreenStatus.ONLINE,  group: 'back'  },
  { name: 'Warehouse Receiving',   orientation: ScreenOrientation.PORTRAIT,  resolutionW: 1080, resolutionH: 1920, status: ScreenStatus.PAIRING, group: 'back'  },
];

function buildSimpleCanvas(
  width: number,
  height: number,
  bg: string,
  headline: string,
  sub: string,
  accentColor: string,
): DesignData {
  const now = new Date().toISOString();
  return {
    version: DESIGN_DATA_VERSION,
    width,
    height,
    backgroundColor: bg,
    canvasJSON: {
      version: '6.0.0',
      objects: [
        {
          type: 'rect',
          left: 0,
          top: 0,
          width,
          height: Math.round(height * 0.18),
          scaleX: 1,
          scaleY: 1,
          angle: 0,
          fill: accentColor,
          opacity: 1,
          originX: 'left',
          originY: 'top',
          data: {
            id: 'demo-band',
            layerName: 'Accent band',
            elementType: 'rect',
            layerVisible: true,
            layerLocked: false,
          },
        },
        {
          type: 'textbox',
          left: Math.round(width * 0.06),
          top: Math.round(height * 0.04),
          width: Math.round(width * 0.88),
          height: Math.round(height * 0.12),
          scaleX: 1,
          scaleY: 1,
          angle: 0,
          fill: '#FFFFFF',
          opacity: 1,
          originX: 'left',
          originY: 'top',
          text: headline,
          fontFamily: 'Inter, system-ui, sans-serif',
          fontSize: Math.round(height / 14),
          fontWeight: '700',
          textAlign: 'left',
          lineHeight: 1.15,
          data: {
            id: 'demo-headline',
            layerName: 'Headline',
            elementType: 'text',
            layerVisible: true,
            layerLocked: false,
          },
        },
        {
          type: 'textbox',
          left: Math.round(width * 0.06),
          top: Math.round(height * 0.78),
          width: Math.round(width * 0.88),
          height: Math.round(height * 0.08),
          scaleX: 1,
          scaleY: 1,
          angle: 0,
          fill: '#A1A1AA',
          opacity: 1,
          originX: 'left',
          originY: 'top',
          text: sub,
          fontFamily: 'Inter, system-ui, sans-serif',
          fontSize: Math.round(height / 28),
          fontWeight: '500',
          textAlign: 'left',
          lineHeight: 1.2,
          data: {
            id: 'demo-sub',
            layerName: 'Subline',
            elementType: 'text',
            layerVisible: true,
            layerLocked: false,
          },
        },
      ],
    },
    layerConfig: [
      { id: 'demo-band', type: ElementType.SHAPE, name: 'Accent band', visible: true, locked: false },
      { id: 'demo-headline', type: ElementType.TEXT, name: 'Headline', visible: true, locked: false },
      { id: 'demo-sub', type: ElementType.TEXT, name: 'Subline', visible: true, locked: false },
    ],
    animationConfig: {},
    animations: null,
    metadata: {
      lastModified: now,
      engineVersion: DESIGN_ENGINE_VERSION,
    },
  };
}

interface DemoDesignSpec {
  name: string;
  description: string;
  width: number;
  height: number;
  status: DesignStatus;
  bg: string;
  accent: string;
  headline: string;
  sub: string;
  tags: string[];
}

const DEMO_DESIGNS: DemoDesignSpec[] = [
  { name: 'Welcome Screen',    description: 'Front-of-house greeter for the lobby.',         width: 1920, height: 1080, status: DesignStatus.PUBLISHED, bg: '#0B0B10', accent: '#4F46E5', headline: 'Welcome to Acme HQ', sub: 'Please check in at reception.',     tags: ['lobby', 'welcome'] },
  { name: 'Daily Specials',    description: 'Cafeteria menu rotation.',                      width: 1920, height: 1080, status: DesignStatus.PUBLISHED, bg: '#1A0F0A', accent: '#F59E0B', headline: "Today's Specials",    sub: 'Soup of the day: Tomato basil.',     tags: ['cafeteria', 'menu'] },
  { name: 'Wifi Info',         description: 'Guest network credentials card.',               width: 1920, height: 1080, status: DesignStatus.PUBLISHED, bg: '#0A1A14', accent: '#10B981', headline: 'Guest Wifi',          sub: 'SSID: AcmeGuest - Password: hello2026', tags: ['wifi', 'guest'] },
  { name: 'Safety Reminder',   description: 'Shop-floor safety bulletin.',                   width: 1920, height: 1080, status: DesignStatus.PUBLISHED, bg: '#1A0A0A', accent: '#EF4444', headline: 'Safety First',        sub: 'PPE required beyond this point.',    tags: ['safety', 'shop'] },
  { name: 'Window LED Promo',  description: 'Tall vertical promo for the storefront LED.',   width: 1080, height: 1920, status: DesignStatus.PUBLISHED, bg: '#0A0A1A', accent: '#A855F7', headline: 'New Arrivals',        sub: 'Spring 2026 collection now in stock.', tags: ['promo', 'window'] },
  { name: 'Cafe Menu Board',   description: 'Vertical cafe menu display.',                   width: 1080, height: 1920, status: DesignStatus.PUBLISHED, bg: '#101010', accent: '#22D3EE', headline: 'Cafe Menu',           sub: 'Pour-over - Espresso - Pastries',     tags: ['cafe', 'menu'] },
  { name: 'Production KPIs',   description: 'Live production metrics (placeholder).',        width: 1920, height: 1080, status: DesignStatus.DRAFT,     bg: '#0E1015', accent: '#3B82F6', headline: 'Line 1 KPIs',         sub: 'Updates every 60 seconds.',          tags: ['kpi', 'production'] },
  { name: '4K Reception Hero', description: 'Ultra-wide reception piece for 4K signage.',    width: 3840, height: 2160, status: DesignStatus.DRAFT,     bg: '#08080F', accent: '#6366F1', headline: 'Welcome',             sub: 'Reception is to your right.',        tags: ['reception', '4k'] },
];

interface DemoTemplateSpec {
  name: string;
  description: string;
  category: TemplateCategory;
  bg: string;
  accent: string;
  headline: string;
  sub: string;
}

const DEMO_TEMPLATES: DemoTemplateSpec[] = [
  { name: 'Demo Retail Welcome',         description: 'Storefront welcome poster.',         category: TemplateCategory.RETAIL,        bg: '#0B0B10', accent: '#F472B6', headline: 'Welcome In',         sub: 'Browse our latest collection.' },
  { name: 'Demo Office Meeting Notice',  description: 'Conference-room status card.',       category: TemplateCategory.OFFICE,        bg: '#0E1015', accent: '#4F46E5', headline: 'Meeting in Progress', sub: 'Quiet please - next slot at 3:00 PM.' },
  { name: 'Demo Hospitality Daily Menu', description: 'Restaurant daily menu layout.',      category: TemplateCategory.HOSPITALITY,   bg: '#1A0F0A', accent: '#F59E0B', headline: "Today's Menu",        sub: 'Soup, sandwich, dessert.' },
  { name: 'Demo Healthcare Wellness',    description: 'Clinic waiting-room info card.',     category: TemplateCategory.HEALTHCARE,    bg: '#0A1A18', accent: '#14B8A6', headline: 'Wellness Tip',        sub: 'Wash your hands for 20 seconds.' },
  { name: 'Demo Event Countdown',        description: 'Generic event countdown layout.',    category: TemplateCategory.EVENTS,        bg: '#0A0A1A', accent: '#A855F7', headline: 'Doors Open Soon',     sub: 'Welcome reception starts at 5:00 PM.' },
];

interface DemoPlaylistSpec {
  name: string;
  description: string;
  designNames: string[];
  itemDuration: number;
}

const DEMO_PLAYLISTS: DemoPlaylistSpec[] = [
  { name: 'Lobby Loop',         description: 'Default front-of-house rotation.',  designNames: ['Welcome Screen', 'Daily Specials', 'Wifi Info'],   itemDuration: 12 },
  { name: 'Cafe Rotation',      description: 'Cafe menu and seasonal promos.',    designNames: ['Cafe Menu Board', 'Daily Specials'],                itemDuration: 20 },
  { name: 'Shop Floor Safety',  description: 'Safety + KPI loop for ops areas.',  designNames: ['Safety Reminder', 'Production KPIs'],               itemDuration: 15 },
  { name: 'Window Promo Loop',  description: 'High-rotation storefront promo.',   designNames: ['Window LED Promo', 'Welcome Screen'],               itemDuration: 8  },
];

interface DemoMediaSpec {
  fileName: string;
  originalName: string;
  mimeType: string;
  width: number;
  height: number;
  tags: string[];
  label: string;
  hue: number;
}

const DEMO_MEDIA: DemoMediaSpec[] = [
  { fileName: 'demo-logo.jpg',         originalName: 'company-logo.jpg',      mimeType: 'image/jpeg', width: 256, height: 256, tags: ['logo', 'brand'],   label: 'Logo',   hue: 0   },
  { fileName: 'demo-poster-lobby.jpg', originalName: 'poster-lobby.jpg',      mimeType: 'image/jpeg', width: 256, height: 256, tags: ['poster', 'lobby'], label: 'Lobby',  hue: 120 },
  { fileName: 'demo-promo-spring.jpg', originalName: 'promo-spring-2026.jpg', mimeType: 'image/jpeg', width: 256, height: 256, tags: ['promo', 'window'], label: 'Promo',  hue: 240 },
];

function readPngFixture(): Buffer | null {
  const candidate = path.resolve(__dirname, 'fixtures', 'sample.png');
  try {
    return fs.readFileSync(candidate);
  } catch {
    return null;
  }
}

function buildPublicUrl(storageKey: string): string {
  const cdn = process.env.STORAGE_CDN_URL ?? '';
  const publicEndpoint = process.env.STORAGE_PUBLIC_ENDPOINT ?? '';
  const endpoint = process.env.STORAGE_ENDPOINT ?? 'http://localhost:4490';
  const bucket = process.env.STORAGE_BUCKET ?? 'vewport';
  if (cdn.length > 0) {
    return cdn.replace(/\/$/, '') + '/' + storageKey;
  }
  const browserBase = (publicEndpoint.length > 0 ? publicEndpoint : endpoint).replace(/\/$/, '');
  return browserBase + '/' + bucket + '/' + storageKey;
}

function buildSeedS3Client(): S3Client {
  const region = process.env.STORAGE_REGION ?? 'us-east-1';
  const endpoint = process.env.STORAGE_ENDPOINT ?? 'http://localhost:4490';
  const driver = process.env.STORAGE_DRIVER ?? 'minio';
  return new S3Client({
    region,
    endpoint,
    forcePathStyle: driver === 'minio',
    credentials: {
      accessKeyId: process.env.STORAGE_ACCESS_KEY ?? 'minioadmin',
      secretAccessKey: process.env.STORAGE_SECRET_KEY ?? 'minioadmin123',
    },
  });
}

function escapeXml(s: string): string {
  return s.replace(/[<>&'"]/g, (c) =>
    c === '<' ? '&lt;' :
    c === '>' ? '&gt;' :
    c === '&' ? '&amp;' :
    c === "'" ? '&apos;' :
    '&quot;'
  );
}

async function generatePlaceholderJpeg(
  label: string,
  hue: number,
): Promise<Buffer> {
  const svg = `
    <svg width="256" height="256" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%"   stop-color="hsl(${hue}, 70%, 55%)"/>
          <stop offset="100%" stop-color="hsl(${(hue + 30) % 360}, 70%, 35%)"/>
        </linearGradient>
      </defs>
      <rect width="256" height="256" fill="url(#g)"/>
      <text x="128" y="140" text-anchor="middle"
            font-family="system-ui,-apple-system,sans-serif"
            font-size="22" font-weight="700" fill="white"
            opacity="0.92">${escapeXml(label)}</text>
    </svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 80 }).toBuffer();
}

async function uploadDemoMedia(
  client: S3Client,
  bucket: string,
  storageKey: string,
  bytes: Buffer,
  contentType: string,
): Promise<void> {
  try {
    await client.send(new PutObjectCommand({
      Bucket: bucket,
      Key: storageKey,
      Body: bytes,
      ContentType: contentType,
    }));
  } catch (err) {
    console.warn('[seed] media upload failed for ' + storageKey + ':', err);
  }
}

interface SeededDemoState {
  screens: Map<string, Screen>;
  designs: Map<string, Design>;
  groups: Map<string, ScreenGroup>;
  playlists: Map<string, Playlist>;
}

async function seedDemoContent(
  orgId: string,
  userId: string,
): Promise<{ counts: Record<string, number>; state: SeededDemoState }> {
  const screenRepo = AppDataSource.getRepository(Screen);
  const groupRepo = AppDataSource.getRepository(ScreenGroup);
  const memberRepo = AppDataSource.getRepository(ScreenGroupMember);
  const designRepo = AppDataSource.getRepository(Design);
  const templateRepo = AppDataSource.getRepository(Template);
  const playlistRepo = AppDataSource.getRepository(Playlist);
  const playlistItemRepo = AppDataSource.getRepository(PlaylistItem);
  const compositionRepo = AppDataSource.getRepository(Composition);
  const scheduleRepo = AppDataSource.getRepository(Schedule);
  const mediaRepo = AppDataSource.getRepository(MediaAsset);
  const s3 = buildSeedS3Client();
  const bucket = process.env.STORAGE_BUCKET ?? 'vewport';

  const state: SeededDemoState = {
    screens: new Map(),
    designs: new Map(),
    groups: new Map(),
    playlists: new Map(),
  };
  const counts: Record<string, number> = {
    screens: 0, screen_groups: 0, designs: 0, templates: 0,
    playlists: 0, playlist_items: 0, schedules: 0, media_assets: 0,
  };

  // --- Screen groups ---
  const groupSpecs: Array<{ key: 'front' | 'back'; name: string; description: string }> = [
    { key: 'front', name: 'Front of house', description: 'Lobby, reception, cafe and customer-facing displays.' },
    { key: 'back',  name: 'Back of house',  description: 'Shop floor, production line, warehouse displays.' },
  ];
  for (const spec of groupSpecs) {
    let group = await groupRepo.findOne({ where: { organizationId: orgId, name: spec.name } });
    if (!group) {
      group = await groupRepo.save(
        groupRepo.create({
          organizationId: orgId,
          name: spec.name,
          description: spec.description,
        }),
      );
    }
    state.groups.set(spec.key, group);
    counts.screen_groups += 1;
  }

  // --- Screens ---
  const slugSeed = orgId.slice(0, 8);
  for (const spec of DEMO_SCREENS) {
    const slugBase = 'demo-' + slugSeed + '-' + slugify(spec.name);
    const existing = await screenRepo.findOne({ where: { organizationId: orgId, name: spec.name } });
    let screen: Screen;
    if (existing) {
      screen = existing;
    } else {
      const now = new Date();
      const lastSeenAt: Date | null =
        spec.status === ScreenStatus.ONLINE
          ? new Date(now.getTime() - 30 * 1000)
          : spec.status === ScreenStatus.OFFLINE
            ? new Date(now.getTime() - 6 * 60 * 60 * 1000)
            : spec.status === ScreenStatus.ERROR
              ? new Date(now.getTime() - 90 * 1000)
              : null;
      screen = await screenRepo.save(
        screenRepo.create({
          organizationId: orgId,
          name: spec.name,
          slug: slugBase,
          orientation: spec.orientation,
          resolutionW: spec.resolutionW,
          resolutionH: spec.resolutionH,
          status: spec.status,
          tokenHash: spec.status === ScreenStatus.PAIRING ? null : 'demo-token-hash-' + slugBase,
          // A screen with a token MUST have an owner — the per-client-ownership
          // migration added CK_screens_no_token_without_owner:
          // NOT (created_by_user_id IS NULL AND token_hash IS NOT NULL).
          // Demo screens are claimed by the demo user; PAIRING screens have no
          // token yet so they can stay in the unclaimed pool (null creator).
          createdByUserId: spec.status === ScreenStatus.PAIRING ? null : userId,
          lastSeenAt,
          lastIp: spec.status === ScreenStatus.PAIRING ? null : '10.0.0.' + (10 + counts.screens),
          userAgent: spec.status === ScreenStatus.PAIRING
            ? null
            : 'VewportPlayer/1.0 (Linux; Demo)',
          currentGroupId: null,
          currentPlaylistId: null,
          metadata: {
            deviceModel: spec.orientation === ScreenOrientation.PORTRAIT ? 'BrightSign XT-244' : 'Generic HDMI Display',
            osVersion: '12.4',
            appVersion: '1.0.0',
          },
        }),
      );
    }
    state.screens.set(spec.name, screen);
    counts.screens += 1;

    if (spec.group) {
      const group = state.groups.get(spec.group);
      if (group) {
        const existingMember = await memberRepo.findOne({
          where: { groupId: group.id, screenId: screen.id },
        });
        if (!existingMember) {
          await memberRepo.save(
            memberRepo.create({ groupId: group.id, screenId: screen.id }),
          );
        }
      }
    }
  }

  // --- Designs ---
  for (const spec of DEMO_DESIGNS) {
    const existing = await designRepo.findOne({
      where: { organizationId: orgId, name: spec.name },
    });
    let design: Design;
    if (existing) {
      design = existing;
    } else {
      design = await designRepo.save(
        designRepo.create({
          organizationId: orgId,
          name: spec.name,
          description: spec.description,
          tags: spec.tags,
          width: spec.width,
          height: spec.height,
          status: spec.status,
          thumbnailUrl: null,
          currentVersion: 1,
          canvasData: buildSimpleCanvas(spec.width, spec.height, spec.bg, spec.headline, spec.sub, spec.accent),
          animationData: null,
          createdById: userId,
          lastEditedById: userId,
        }),
      );
    }
    state.designs.set(spec.name, design);
    counts.designs += 1;
  }

  // --- System templates (global, isSystem=true) ---
  for (const spec of DEMO_TEMPLATES) {
    const existing = await templateRepo.findOne({
      where: { name: spec.name, isSystem: true },
    });
    if (existing) {
      counts.templates += 1;
      continue;
    }
    const canvas = buildSimpleCanvas(1920, 1080, spec.bg, spec.headline, spec.sub, spec.accent);
    await templateRepo.save(
      templateRepo.create({
        name: spec.name,
        description: spec.description,
        category: spec.category,
        thumbnailUrl: null,
        canvasData: canvas,
        width: 1920,
        height: 1080,
        isSystem: true,
        usageCount: 0,
        organizationId: null,
        createdByUserId: null,
      }),
    );
    counts.templates += 1;
  }

  // --- Playlists + items ---
  const baseDefaults: PlaylistDefaults = {
    itemDurationSeconds: 10,
    transition: { type: TransitionType.FADE, durationMs: 400 },
  };
  for (const spec of DEMO_PLAYLISTS) {
    const designs = spec.designNames
      .map((name) => state.designs.get(name))
      .filter((d): d is Design => Boolean(d));
    if (designs.length === 0) continue;

    let playlist = await playlistRepo.findOne({
      where: { organizationId: orgId, name: spec.name },
    });
    if (!playlist) {
      playlist = await playlistRepo.save(
        playlistRepo.create({
          organizationId: orgId,
          createdByUserId: userId,
          name: spec.name,
          description: spec.description,
          defaults: { ...baseDefaults, itemDurationSeconds: spec.itemDuration },
          itemCount: designs.length,
          totalDurationSeconds: designs.length * spec.itemDuration,
        }),
      );
      let position = 0;
      for (const design of designs) {
        // Phase 7: a playlist item references a Composition (the legacy
        // direct design_id column was dropped). Wrap each demo design in a
        // one-placement auto-composition, mirroring
        // CompositionsService.findOrCreateAutoForDesign.
        const composition = await compositionRepo.save(
          compositionRepo.create({
            organizationId: orgId,
            name: design.name,
            description: null,
            canvasW: design.width,
            canvasH: design.height,
            backgroundColor: null,
            placements: [
              {
                id: crypto.randomUUID().replace(/-/g, ''),
                transform: { x: 0, y: 0, w: design.width, h: design.height, zIndex: 0 },
                content: { kind: 'design', designId: design.id },
                fitMode: 'contain',
                opacity: 1,
              },
            ],
            thumbnailUrl: null,
            status: CompositionStatus.PUBLISHED,
            currentVersion: 1,
            isAuto: true,
            createdById: userId,
            lastEditedById: userId,
          }),
        );
        await playlistItemRepo.save(
          playlistItemRepo.create({
            playlistId: playlist.id,
            compositionId: composition.id,
            position,
            durationSecondsOverride: null,
            transitionOverride: null,
          }),
        );
        position += 1;
        counts.playlist_items += 1;
      }
    }
    state.playlists.set(spec.name, playlist);
    counts.playlists += 1;
  }

  // --- Schedules ---
  const lobbyLoop = state.playlists.get('Lobby Loop');
  const cafeRot = state.playlists.get('Cafe Rotation');
  const shopSafety = state.playlists.get('Shop Floor Safety');
  const windowPromo = state.playlists.get('Window Promo Loop');
  const lobbyScreen = state.screens.get('Lobby Display');
  const cafeScreen = state.screens.get('Cafe Menu');
  const windowScreen = state.screens.get('Window LED');
  const frontGroup = state.groups.get('front');
  const backGroup = state.groups.get('back');

  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;

  interface ScheduleSpec {
    name: string;
    targetType: ScheduleTargetType;
    targetId: string;
    contentType: ScheduleContentType;
    contentId: string;
    recurrence: ScheduleRecurrence;
    startsAt: Date | null;
    endsAt: Date | null;
    startTimeOfDay: string | null;
    endTimeOfDay: string | null;
    daysOfWeek: number[];
    priority: number;
  }

  const scheduleSpecs: ScheduleSpec[] = [];
  if (frontGroup && lobbyLoop) {
    scheduleSpecs.push({
      name: 'Front-of-house always-on',
      targetType: ScheduleTargetType.SCREEN_GROUP, targetId: frontGroup.id,
      contentType: ScheduleContentType.PLAYLIST, contentId: lobbyLoop.id,
      recurrence: ScheduleRecurrence.ALWAYS,
      startsAt: null, endsAt: null,
      startTimeOfDay: null, endTimeOfDay: null,
      daysOfWeek: [], priority: 10,
    });
  }
  if (cafeScreen && cafeRot) {
    scheduleSpecs.push({
      name: 'Cafe lunch rush',
      targetType: ScheduleTargetType.SCREEN, targetId: cafeScreen.id,
      contentType: ScheduleContentType.PLAYLIST, contentId: cafeRot.id,
      recurrence: ScheduleRecurrence.WEEKLY,
      startsAt: null, endsAt: null,
      startTimeOfDay: '11:00:00', endTimeOfDay: '14:30:00',
      daysOfWeek: [1, 2, 3, 4, 5], priority: 80,
    });
  }
  if (backGroup && shopSafety) {
    scheduleSpecs.push({
      name: 'Shop floor weekday safety loop',
      targetType: ScheduleTargetType.SCREEN_GROUP, targetId: backGroup.id,
      contentType: ScheduleContentType.PLAYLIST, contentId: shopSafety.id,
      recurrence: ScheduleRecurrence.WEEKLY,
      startsAt: null, endsAt: null,
      startTimeOfDay: '06:00:00', endTimeOfDay: '18:00:00',
      daysOfWeek: [1, 2, 3, 4, 5], priority: 50,
    });
  }
  if (windowScreen && windowPromo) {
    scheduleSpecs.push({
      name: 'Spring window promo (current week)',
      targetType: ScheduleTargetType.SCREEN, targetId: windowScreen.id,
      contentType: ScheduleContentType.PLAYLIST, contentId: windowPromo.id,
      recurrence: ScheduleRecurrence.ONCE,
      startsAt: new Date(now - 2 * dayMs),
      endsAt: new Date(now + 5 * dayMs),
      startTimeOfDay: null, endTimeOfDay: null,
      daysOfWeek: [], priority: 90,
    });
  }
  // Phase 7 narrowed schedules off direct DESIGN targets — a schedule now
  // points at a PLAYLIST (the design reaches a screen via a composition in a
  // playlist). These two "one-off event" demo schedules target the relevant
  // playlists instead of a bare design.
  if (lobbyScreen && lobbyLoop) {
    scheduleSpecs.push({
      name: 'Lobby launch event (last week)',
      targetType: ScheduleTargetType.SCREEN, targetId: lobbyScreen.id,
      contentType: ScheduleContentType.PLAYLIST, contentId: lobbyLoop.id,
      recurrence: ScheduleRecurrence.ONCE,
      startsAt: new Date(now - 9 * dayMs),
      endsAt: new Date(now - 7 * dayMs),
      startTimeOfDay: null, endTimeOfDay: null,
      daysOfWeek: [], priority: 30,
    });
  }
  if (frontGroup && windowPromo) {
    scheduleSpecs.push({
      name: 'Holiday takeover (next month)',
      targetType: ScheduleTargetType.SCREEN_GROUP, targetId: frontGroup.id,
      contentType: ScheduleContentType.PLAYLIST, contentId: windowPromo.id,
      recurrence: ScheduleRecurrence.ONCE,
      startsAt: new Date(now + 25 * dayMs),
      endsAt: new Date(now + 40 * dayMs),
      startTimeOfDay: null, endTimeOfDay: null,
      daysOfWeek: [], priority: 95,
    });
  }

  for (const spec of scheduleSpecs) {
    const existing = await scheduleRepo.findOne({
      where: { organizationId: orgId, name: spec.name },
    });
    if (existing) {
      counts.schedules += 1;
      continue;
    }
    await scheduleRepo.save(
      scheduleRepo.create({
        organizationId: orgId,
        name: spec.name,
        targetType: spec.targetType,
        targetId: spec.targetId,
        contentType: spec.contentType,
        contentId: spec.contentId,
        recurrence: spec.recurrence,
        startsAt: spec.startsAt,
        endsAt: spec.endsAt,
        startTimeOfDay: spec.startTimeOfDay,
        endTimeOfDay: spec.endTimeOfDay,
        daysOfWeek: spec.daysOfWeek,
        monthlyDayOfMonth: null,
        monthlyLastDayOfMonth: false,
        priority: spec.priority,
        createdByUserId: userId,
      }),
    );
    counts.schedules += 1;
  }

  // --- Media assets ---
  // Freshly-created rows are queued for the media worker AFTER the loop —
  // existing rows (skip branch) are left to backfill-media-variants.ts.
  const demoMediaJobs: MediaJobData[] = [];
  for (const spec of DEMO_MEDIA) {
    const storageKey = 'demo/' + orgId + '/' + spec.fileName;
    const existing = await mediaRepo.findOne({
      where: { organizationId: orgId, fileName: spec.fileName },
    });
    if (existing) {
      counts.media_assets += 1;
      continue;
    }
    // Generate a tiny gradient JPEG so MinIO actually has bytes to serve
    // (rather than the Media Library showing broken-image fallbacks).
    const bytes = await generatePlaceholderJpeg(spec.label, spec.hue);
    await uploadDemoMedia(s3, bucket, storageKey, bytes, spec.mimeType);
    // Each media row gets a unique sha256 (file + storageKey) so the
    // (org_id, checksum_sha256) UNIQUE constraint doesn't reject the
    // multiple demo rows that all reference the same fixture buffer.
    const hasher = crypto.createHash('sha256');
    hasher.update(bytes);
    hasher.update(storageKey);
    const checksum = hasher.digest('hex');
    const url = buildPublicUrl(storageKey);
    const savedMedia = await mediaRepo.save(
      mediaRepo.create({
        organizationId: orgId,
        fileName: spec.fileName,
        originalName: spec.originalName,
        mediaType: MediaType.IMAGE,
        mimeType: spec.mimeType,
        fileSize: bytes.length,
        width: spec.width,
        height: spec.height,
        duration: null,
        url,
        // NEVER `thumbnailUrl: url` — stamping the full-resolution original as
        // its own "thumbnail" defeats every preview tier. NULL until the media
        // worker authors the real 640w thumbnail (jobs enqueued below).
        thumbnailUrl: null,
        storageKey,
        checksumSha256: checksum,
        tags: spec.tags,
        status: MediaAssetStatus.READY,
        uploadedByUserId: userId,
        renditions: [],
        hlsManifestKey: null,
        transcodeStatus: 'skipped',
        optimizedVariants: null,
      }),
    );
    demoMediaJobs.push({
      mediaId: savedMedia.id,
      organizationId: orgId,
      mimeType: spec.mimeType,
      storageKey,
    });
    counts.media_assets += 1;
  }

  // Run every freshly-created demo image through the normal media worker
  // pipeline (640w thumbnail + webp/avif variants) — the same queue name +
  // payload shape MediaService uses, so the running dev worker drains them.
  // Best-effort: a dead Redis logs a warning (backfill-media-variants.ts
  // covers the rows later) and never fails the seed.
  await enqueueDemoMediaJobs(demoMediaJobs);

  return { counts, state };
}

/**
 * Mirror of `buildRedisOptions` (src/config/redis.config.ts) using process.env
 * directly so this standalone script needs no Nest ConfigService — identical
 * to scripts/backfill-media-variants.ts, jobs land on the queue the running
 * media worker consumes.
 */
function redisOptionsFromEnv(): RedisOptions {
  const password = process.env['REDIS_PASSWORD'];
  const useTls = process.env['REDIS_TLS'] === 'true';
  return {
    host: process.env['REDIS_HOST'] ?? '127.0.0.1',
    port: Number(process.env['REDIS_PORT'] ?? '6379'),
    db: Number(process.env['REDIS_DB'] ?? '0'),
    password: password && password.length > 0 ? password : undefined,
    tls: useTls ? {} : undefined,
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
  };
}

async function enqueueDemoMediaJobs(jobs: ReadonlyArray<MediaJobData>): Promise<void> {
  if (jobs.length === 0) return;
  let queue: Queue<MediaJobData> | null = null;
  try {
    queue = new Queue<MediaJobData>(MEDIA_QUEUE, { connection: redisOptionsFromEnv() });
    for (const job of jobs) {
      await queue.add('process', job, {
        // Stable, colon-free jobId so a re-run de-dupes against a queued job.
        jobId: 'seed-media-' + job.mediaId,
      });
    }
    console.log(
      `[seed] enqueued ${jobs.length} media-process job(s) onto "${MEDIA_QUEUE}" (thumbnail + variants)`,
    );
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    console.warn(
      `[seed] WARN: failed to enqueue media-process jobs (${msg}) — run ` +
        'scripts/backfill-media-variants.ts --apply once Redis is reachable.',
    );
  } finally {
    if (queue) await queue.close().catch(() => undefined);
  }
}

async function run(): Promise<void> {
  const cfg = readConfig();

  console.log('[seed] Initializing TypeORM DataSource...');
  try {
    await AppDataSource.initialize();
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error(`[seed] FAILED to connect to database: ${msg}`);
    console.error('[seed] Is docker-compose up? Has the migration run? (pnpm run migration:run)');
    throw error;
  }

  try {
    const userRepo = AppDataSource.getRepository(User);
    const orgRepo = AppDataSource.getRepository(Organization);
    const membershipRepo = AppDataSource.getRepository(Membership);
    const designRepo = AppDataSource.getRepository(Design);

    // --- User ---
    let user = await userRepo.findOne({ where: { email: cfg.email } });
    // Tracked so the summary never advertises a password we did not set: the
    // skip branch leaves whatever hash is already stored, so printing
    // `cfg.password` there sends people to a 401 and looks like a broken stack.
    let userPasswordWasSet = false;
    if (user) {
      console.log(`[seed] user:    SKIPPED — ${cfg.email} already exists (id=${user.id})`);
    } else {
      userPasswordWasSet = true;
      const passwordHash = await bcrypt.hash(cfg.password, BCRYPT_ROUNDS);
      user = await userRepo.save(
        userRepo.create({
          email: cfg.email,
          passwordHash,
          firstName: cfg.firstName,
          lastName: cfg.lastName,
          systemRole: SystemRole.USER,
          emailVerified: true,
        }),
      );
      console.log(`[seed] user:    CREATED — ${cfg.email} (id=${user.id})`);
    }

    // --- Organization ---
    let org = await orgRepo.findOne({ where: { name: cfg.orgName } });
    if (org) {
      console.log(
        `[seed] org:     SKIPPED — "${cfg.orgName}" already exists (id=${org.id}, slug=${org.slug})`,
      );
    } else {
      const slug = await allocateSlug(orgRepo, cfg.orgName);
      org = await orgRepo.save(
        orgRepo.create({
          name: cfg.orgName,
          slug,
          plan: OrgPlan.FREE,
          settings: {},
          limits: { ...PLAN_LIMITS[OrgPlan.FREE] },
          branding: null,
        }),
      );
      console.log(`[seed] org:     CREATED — "${cfg.orgName}" (id=${org.id}, slug=${org.slug})`);
    }

    // --- Membership ---
    let membership = await membershipRepo.findOne({
      where: { userId: user.id, organizationId: org.id },
    });
    if (membership) {
      const stateChanges: string[] = [];
      if (membership.role !== OrgRole.OWNER) {
        membership.role = OrgRole.OWNER;
        stateChanges.push('role→owner');
      }
      if (!membership.isActive) {
        membership.isActive = true;
        stateChanges.push('isActive→true');
      }
      if (stateChanges.length > 0) {
        membership = await membershipRepo.save(membership);
        console.log(
          `[seed] member:  UPDATED — id=${membership.id} (${stateChanges.join(', ')})`,
        );
      } else {
        console.log(
          `[seed] member:  SKIPPED — already owner+active (id=${membership.id})`,
        );
      }
    } else {
      try {
        membership = await membershipRepo.save(
          membershipRepo.create({
            userId: user.id,
            organizationId: org.id,
            role: OrgRole.OWNER,
            isActive: true,
          }),
        );
        console.log(`[seed] member:  CREATED — owner (id=${membership.id})`);
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error);
        if (msg.toLowerCase().includes('duplicate') || msg.includes('UQ_memberships_user_org')) {
          const existing = await membershipRepo.findOneOrFail({
            where: { userId: user.id, organizationId: org.id },
          });
          console.log(
            `[seed] member:  SKIPPED — duplicate race, existing row found (id=${existing.id})`,
          );
          membership = existing;
        } else {
          throw error;
        }
      }
    }

    // --- Demo content options (CLI flag / env var) ---
    const demoOpts = readDemoOptions();

    // --- Optional clean phase ---
    // When --clean / SEED_CLEAN=1 is set we wipe all org-scoped content
    // tables for the demo org. This runs BEFORE the demo-design block so
    // the existing recreate path repopulates the sentinel row that the E2E
    // suite depends on (DEMO_DESIGN_ID).
    if (demoOpts.clean) {
      console.log(`[seed:clean] Wiping org-scoped content for org ${org.id}...`);
      await cleanDemoOrg(org.id);
      console.log('[seed:clean] Done. Account-level rows (user / org / membership) preserved.');
    }

    // When seeding demo content, bump the org to PROFESSIONAL so the FREE
    // 1-screen / 5-design caps don't render the dashboard noisy. The
    // E2E `screens.spec.ts` deletes its own screens during setup so this
    // change does not break the existing test contract.
    if (demoOpts.demo && org.plan !== OrgPlan.PROFESSIONAL) {
      org.plan = OrgPlan.PROFESSIONAL;
      org.limits = { ...PLAN_LIMITS[OrgPlan.PROFESSIONAL] };
      org = await orgRepo.save(org);
      console.log(`[seed] org:     UPGRADED — plan -> professional (${org.id})`);
    }

    // --- Demo design ---
    const existingDesign = await designRepo.findOne({ where: { id: DEMO_DESIGN_ID } });
    if (existingDesign) {
      console.log(
        `[seed] design:  SKIPPED — "${DEMO_DESIGN_NAME}" already exists (id=${existingDesign.id})`,
      );
    } else {
      const demoDesign = await designRepo.save(
        designRepo.create({
          id: DEMO_DESIGN_ID,
          organizationId: org.id,
          name: DEMO_DESIGN_NAME,
          description: 'Sandbox design for the in-browser designer and E2E tests.',
          tags: ['demo'],
          width: DEMO_CANVAS_WIDTH,
          height: DEMO_CANVAS_HEIGHT,
          status: DesignStatus.DRAFT,
          thumbnailUrl: null,
          currentVersion: 1,
          canvasData: buildDemoCanvas(),
          animationData: null,
          createdById: user.id,
          lastEditedById: user.id,
        }),
      );
      console.log(`[seed] design:  CREATED — "${DEMO_DESIGN_NAME}" (id=${demoDesign.id})`);
    }

    // --- Demo content phase ---
    let demoCounts: Record<string, number> | null = null;
    if (demoOpts.demo) {
      console.log('[seed:demo] Seeding screens / groups / designs / templates / playlists / schedules / media...');
      const result = await seedDemoContent(org.id, user.id);
      demoCounts = result.counts;
      console.log('[seed:demo] Done.');
    }

    // The demo org has multiple memberships in some envs — re-resolve the
    // current user's membership row for the summary print so we never log
    // a stale role from before the clean phase.
    const summaryMembership = await membershipRepo.findOneOrFail({
      where: { userId: user.id, organizationId: org.id },
    });

    console.log('');
    console.log('[seed] -----------------------------------------------------------');
    console.log('[seed] Seed complete. Login with:');
    console.log(`[seed]   email:    ${cfg.email}`);
    console.log(
      userPasswordWasSet
        ? `[seed]   password: ${cfg.password}`
        : `[seed]   password: (unchanged — user already existed; the stored hash was NOT reset)`,
    );
    console.log(
      `[seed]   org:      ${org.name} (slug=${org.slug}, plan=${org.plan}, role=${summaryMembership.role})`,
    );
    console.log(`[seed]   design:   ${DEMO_DESIGN_NAME} (id=${DEMO_DESIGN_ID})`);
    if (demoCounts) {
      console.log('[seed]');
      console.log('[seed] Demo content totals (touched, idempotent):');
      for (const [label, n] of Object.entries(demoCounts)) {
        console.log(`[seed]   ${label.padEnd(16)} ${n}`);
      }
    }
    console.log('[seed] -----------------------------------------------------------');
  } finally {
    await AppDataSource.destroy();
  }
}

run()
  .then(() => {
    process.exit(0);
  })
  .catch((error: unknown) => {
    const err = error instanceof Error ? error : new Error(String(error));
    console.error(`[seed] ERROR: ${err.message}`);
    if (err.stack) {
      console.error(err.stack);
    }
    process.exit(1);
  });
