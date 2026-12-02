import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Seed the 21 curated SYSTEM templates (3 designs × 7 categories) so the
 * Templates gallery "System" tab is populated in EVERY environment on deploy —
 * not only when someone remembers to run `apps/api/scripts/seed-templates.mjs`
 * by hand (which had never been run against prod, leaving the System tab empty).
 *
 * Idempotent by design (Decision #82 keeps system templates global / no org FK):
 *  - Keyed on the stable natural key (name, category) — the SAME key the CLI
 *    seed script uses. There is no unique constraint on that pair, so we
 *    check-then-insert per row rather than `ON CONFLICT`; re-running, or running
 *    against a DB that already has the rows (e.g. a dev box where the script
 *    ran), is a no-op and never duplicates.
 *  - An existing matching row is left ENTIRELY untouched here (its
 *    `usage_count` and any later canvas edits are preserved). The CLI script
 *    remains the tool for force-refreshing canvas/thumbnail on a dev box.
 *
 * Thumbnails: the legacy catalog pointed `thumbnail_url` at the now-dead
 * `via.placeholder.com` service. We insert NULL instead, so the gallery renders
 * its typed placeholder card (TemplateCard) rather than a broken external image.
 *
 * The catalog (names, categories, descriptions, canvas builders, palette) is an
 * exact, self-contained mirror of `apps/api/scripts/seed-templates.mjs`. It is
 * inlined rather than imported because this migration runs through the TypeORM
 * CLI (ts-node / compiled CJS) where importing the standalone ESM `.mjs` script
 * is fragile; keeping both in lockstep is a single small data table.
 *
 * down() removes ONLY the global system rows this migration is responsible for
 * (is_system = true, organization_id IS NULL, matching a catalog name+category).
 */

const DESIGN_DATA_VERSION = 1;
const DESIGN_ENGINE_VERSION = '0.1.0';
const CANVAS_W = 1920;
const CANVAS_H = 1080;

type TemplateCategoryName =
  | 'RETAIL'
  | 'OFFICE'
  | 'HEALTHCARE'
  | 'HOSPITALITY'
  | 'EDUCATION'
  | 'EVENTS'
  | 'ANNOUNCEMENTS';

interface FabricObjectData {
  id: string;
  layerName: string;
  elementType: string;
  layerVisible: boolean;
  layerLocked: boolean;
}

interface FabricObject {
  type: 'rect' | 'textbox' | 'ellipse';
  left: number;
  top: number;
  width: number;
  height: number;
  rx?: number;
  ry?: number;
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

interface RectArgs {
  id: string;
  name: string;
  left: number;
  top: number;
  width: number;
  height: number;
  fill: string;
  opacity?: number;
}

interface TextArgs {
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
  fontFamily?: string;
}

interface TemplateDefinition {
  name: string;
  category: TemplateCategoryName;
  description: string;
  bg: string;
  build: (slug: string) => FabricObject[];
}

// ---------- Canvas builders (mirror seed-templates.mjs) ----------

function makeRect({
  id,
  name,
  left,
  top,
  width,
  height,
  fill,
  opacity = 1,
}: RectArgs): FabricObject {
  return {
    type: 'rect',
    left,
    top,
    width,
    height,
    scaleX: 1,
    scaleY: 1,
    angle: 0,
    fill,
    opacity,
    originX: 'left',
    originY: 'top',
    data: {
      id,
      layerName: name,
      elementType: 'rect',
      layerVisible: true,
      layerLocked: false,
    },
  };
}

function makeText({
  id,
  name,
  left,
  top,
  width,
  height,
  text,
  fontSize,
  fontWeight = '600',
  fill = '#FFFFFF',
  textAlign = 'left',
  fontFamily = 'Inter, system-ui, sans-serif',
}: TextArgs): FabricObject {
  return {
    type: 'textbox',
    left,
    top,
    width,
    height,
    scaleX: 1,
    scaleY: 1,
    angle: 0,
    fill,
    opacity: 1,
    originX: 'left',
    originY: 'top',
    text,
    fontFamily,
    fontSize,
    fontWeight,
    textAlign,
    lineHeight: 1.2,
    data: {
      id,
      layerName: name,
      elementType: 'text',
      layerVisible: true,
      layerLocked: false,
    },
  };
}

function makeEllipse({
  id,
  name,
  left,
  top,
  width,
  height,
  fill,
  opacity = 1,
}: RectArgs): FabricObject {
  return {
    type: 'ellipse',
    left,
    top,
    width,
    height,
    rx: width / 2,
    ry: height / 2,
    scaleX: 1,
    scaleY: 1,
    angle: 0,
    fill,
    opacity,
    originX: 'left',
    originY: 'top',
    data: {
      id,
      layerName: name,
      elementType: 'ellipse',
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
      // Embed the page colour INSIDE canvasJSON twice, under both keys, as
      // defense in depth — they protect DIFFERENT consumers:
      //
      //   • `background`      — the ONLY key Fabric v6 `loadFromJSON` reads back
      //     into `canvas.backgroundColor`. (It IGNORES a `backgroundColor` key
      //     in the JSON.) Embedding it means the editor canvas gets the page
      //     colour from the JSON itself; the design-engine deserialize re-assert
      //     of the top-level `backgroundColor` remains the authoritative restore
      //     (and the only thing that survives a JSON with no `background` key).
      //   • `backgroundColor` — what the DOM PLAYER's canvasJson.backgroundColor
      //     fallback reads (render.ts) if the top-level were ever missing.
      //
      // The top-level `backgroundColor` above is still the primary source for
      // both the editor (via the re-assert) and the player (its first choice).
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

// ---------- Template definitions (mirror seed-templates.mjs) ----------

const TEMPLATE_DEFINITIONS: TemplateDefinition[] = [
  // -------- RETAIL --------
  {
    name: 'Weekly Sale',
    category: 'RETAIL',
    description: 'Loud weekly-sale promo with price callout.',
    bg: '#0B0B10',
    build: (slug) => [
      makeRect({ id: slug + '-band', name: 'Hero band', left: 0, top: 0, width: 1920, height: 260, fill: '#DC2626' }),
      makeText({ id: slug + '-title', name: 'Title', left: 120, top: 80, width: 1680, height: 120, text: 'WEEKLY SALE', fontSize: 96, fontWeight: '800' }),
      makeText({ id: slug + '-subtitle', name: 'Subtitle', left: 120, top: 360, width: 1200, height: 80, text: 'Up to 50% off selected items', fontSize: 56, fill: '#F9FAFB' }),
      makeEllipse({ id: slug + '-badge', name: 'Discount badge', left: 1420, top: 360, width: 360, height: 360, fill: '#F59E0B' }),
      makeText({ id: slug + '-badge-label', name: 'Badge label', left: 1420, top: 470, width: 360, height: 140, text: '50% OFF', fontSize: 72, fontWeight: '800', fill: '#111827', textAlign: 'center' }),
      makeText({ id: slug + '-cta', name: 'CTA', left: 120, top: 900, width: 1200, height: 60, text: 'Ends Sunday. In-store only.', fontSize: 36, fill: '#A1A1AA' }),
    ],
  },
  {
    name: 'New Arrivals',
    category: 'RETAIL',
    description: 'Showcase latest stock with a clean photo frame.',
    bg: '#FFFFFF',
    build: (slug) => [
      makeRect({ id: slug + '-frame', name: 'Photo frame', left: 120, top: 120, width: 840, height: 840, fill: '#E5E7EB' }),
      makeText({ id: slug + '-eyebrow', name: 'Eyebrow', left: 1040, top: 160, width: 760, height: 60, text: 'JUST IN', fontSize: 40, fontWeight: '700', fill: '#DC2626' }),
      makeText({ id: slug + '-title', name: 'Title', left: 1040, top: 240, width: 760, height: 180, text: 'New arrivals this week', fontSize: 80, fontWeight: '800', fill: '#111827' }),
      makeText({ id: slug + '-body', name: 'Body', left: 1040, top: 480, width: 760, height: 180, text: 'Fresh looks, limited sizes. See the collection in-store today.', fontSize: 36, fill: '#374151' }),
      makeRect({ id: slug + '-cta', name: 'CTA', left: 1040, top: 760, width: 320, height: 80, fill: '#111827' }),
      makeText({ id: slug + '-cta-label', name: 'CTA label', left: 1040, top: 780, width: 320, height: 60, text: 'Shop now', fontSize: 32, fontWeight: '700', fill: '#FFFFFF', textAlign: 'center' }),
    ],
  },
  {
    name: 'Store Hours',
    category: 'RETAIL',
    description: 'Clear opening hours grid for shopfronts.',
    bg: '#0F172A',
    build: (slug) => [
      makeText({ id: slug + '-title', name: 'Title', left: 120, top: 140, width: 1680, height: 120, text: 'Store Hours', fontSize: 96, fontWeight: '800' }),
      makeRect({ id: slug + '-divider', name: 'Divider', left: 120, top: 300, width: 400, height: 6, fill: '#38BDF8' }),
      makeText({ id: slug + '-weekday', name: 'Weekday', left: 120, top: 420, width: 800, height: 60, text: 'Mon–Fri   8:00 AM – 9:00 PM', fontSize: 44, fontWeight: '600', fill: '#F1F5F9' }),
      makeText({ id: slug + '-sat', name: 'Saturday', left: 120, top: 540, width: 800, height: 60, text: 'Saturday  9:00 AM – 9:00 PM', fontSize: 44, fontWeight: '600', fill: '#F1F5F9' }),
      makeText({ id: slug + '-sun', name: 'Sunday', left: 120, top: 660, width: 800, height: 60, text: 'Sunday   10:00 AM – 6:00 PM', fontSize: 44, fontWeight: '600', fill: '#F1F5F9' }),
    ],
  },

  // -------- OFFICE --------
  {
    name: 'Welcome Lobby',
    category: 'OFFICE',
    description: 'Warm welcome board for the reception area.',
    bg: '#111827',
    build: (slug) => [
      makeRect({ id: slug + '-accent', name: 'Accent bar', left: 0, top: 0, width: 20, height: 1080, fill: '#4F46E5' }),
      makeText({ id: slug + '-eyebrow', name: 'Eyebrow', left: 120, top: 200, width: 1680, height: 60, text: 'WELCOME', fontSize: 40, fontWeight: '700', fill: '#A5B4FC' }),
      makeText({ id: slug + '-title', name: 'Title', left: 120, top: 280, width: 1680, height: 140, text: 'Good to have you here.', fontSize: 96, fontWeight: '800' }),
      makeText({ id: slug + '-body', name: 'Body', left: 120, top: 500, width: 1680, height: 80, text: 'Please sign in with the receptionist.', fontSize: 44, fill: '#CBD5E1' }),
    ],
  },
  {
    name: 'Meeting Room Status',
    category: 'OFFICE',
    description: 'Live availability board for a meeting room.',
    bg: '#064E3B',
    build: (slug) => [
      makeEllipse({ id: slug + '-dot', name: 'Status dot', left: 120, top: 140, width: 60, height: 60, fill: '#10B981' }),
      makeText({ id: slug + '-status', name: 'Status', left: 220, top: 140, width: 1600, height: 60, text: 'AVAILABLE', fontSize: 48, fontWeight: '800', fill: '#D1FAE5' }),
      makeText({ id: slug + '-room', name: 'Room name', left: 120, top: 280, width: 1680, height: 140, text: 'Oak Room', fontSize: 120, fontWeight: '800' }),
      makeText({ id: slug + '-next', name: 'Next meeting', left: 120, top: 500, width: 1680, height: 60, text: 'Next: Product sync at 2:30 PM', fontSize: 44, fill: '#BBF7D0' }),
      makeText({ id: slug + '-capacity', name: 'Capacity', left: 120, top: 620, width: 1680, height: 60, text: 'Capacity: 8  ·  Video conferencing', fontSize: 36, fill: '#A7F3D0' }),
    ],
  },
  {
    name: 'Company Announcement',
    category: 'OFFICE',
    description: 'Share internal news with a quote-style layout.',
    bg: '#1E293B',
    build: (slug) => [
      makeText({ id: slug + '-eyebrow', name: 'Eyebrow', left: 120, top: 140, width: 1680, height: 60, text: 'ANNOUNCEMENT', fontSize: 36, fontWeight: '700', fill: '#60A5FA' }),
      makeText({ id: slug + '-title', name: 'Title', left: 120, top: 240, width: 1680, height: 180, text: 'Q2 all-hands Friday at 3 PM', fontSize: 88, fontWeight: '800' }),
      makeText({ id: slug + '-body', name: 'Body', left: 120, top: 480, width: 1680, height: 260, text: 'Join us in the main auditorium or stream from your desk. Agenda in your inbox.', fontSize: 44, fill: '#CBD5E1' }),
      makeRect({ id: slug + '-cta', name: 'CTA bar', left: 120, top: 820, width: 620, height: 80, fill: '#2563EB' }),
      makeText({ id: slug + '-cta-label', name: 'CTA label', left: 120, top: 840, width: 620, height: 60, text: 'Read the full memo', fontSize: 32, fontWeight: '700', fill: '#FFFFFF', textAlign: 'center' }),
    ],
  },

  // -------- HEALTHCARE --------
  {
    name: 'Wait Times',
    category: 'HEALTHCARE',
    description: 'Display current wait times for departments.',
    bg: '#0F172A',
    build: (slug) => [
      makeText({ id: slug + '-title', name: 'Title', left: 120, top: 120, width: 1680, height: 100, text: 'Current Wait Times', fontSize: 80, fontWeight: '800' }),
      makeRect({ id: slug + '-divider', name: 'Divider', left: 120, top: 240, width: 400, height: 6, fill: '#22D3EE' }),
      makeText({ id: slug + '-row1', name: 'ER', left: 120, top: 340, width: 1200, height: 60, text: 'Emergency Room', fontSize: 48, fontWeight: '600', fill: '#F1F5F9' }),
      makeText({ id: slug + '-row1-val', name: 'ER wait', left: 1420, top: 340, width: 380, height: 60, text: '~ 45 min', fontSize: 48, fontWeight: '700', fill: '#22D3EE', textAlign: 'right' }),
      makeText({ id: slug + '-row2', name: 'Urgent', left: 120, top: 460, width: 1200, height: 60, text: 'Urgent Care', fontSize: 48, fontWeight: '600', fill: '#F1F5F9' }),
      makeText({ id: slug + '-row2-val', name: 'Urgent wait', left: 1420, top: 460, width: 380, height: 60, text: '~ 20 min', fontSize: 48, fontWeight: '700', fill: '#22D3EE', textAlign: 'right' }),
    ],
  },
  {
    name: 'Safety Protocols',
    category: 'HEALTHCARE',
    description: 'Reminder card for hand hygiene and masking.',
    bg: '#064E3B',
    build: (slug) => [
      makeText({ id: slug + '-eyebrow', name: 'Eyebrow', left: 120, top: 140, width: 1680, height: 60, text: 'KEEPING YOU SAFE', fontSize: 36, fontWeight: '700', fill: '#6EE7B7' }),
      makeText({ id: slug + '-title', name: 'Title', left: 120, top: 240, width: 1680, height: 140, text: 'Wash. Mask. Distance.', fontSize: 96, fontWeight: '800' }),
      makeText({ id: slug + '-body', name: 'Body', left: 120, top: 480, width: 1680, height: 120, text: 'Please wash hands on arrival and wear a mask in patient areas.', fontSize: 44, fill: '#D1FAE5' }),
      makeRect({ id: slug + '-strip', name: 'Footer strip', left: 0, top: 1000, width: 1920, height: 80, fill: '#10B981' }),
      makeText({ id: slug + '-footer', name: 'Footer', left: 0, top: 1020, width: 1920, height: 60, text: 'Thank you for protecting our community.', fontSize: 36, fontWeight: '600', fill: '#FFFFFF', textAlign: 'center' }),
    ],
  },
  {
    name: 'Clinic Hours',
    category: 'HEALTHCARE',
    description: 'Clear hours board for a walk-in clinic.',
    bg: '#F8FAFC',
    build: (slug) => [
      makeText({ id: slug + '-title', name: 'Title', left: 120, top: 140, width: 1680, height: 120, text: 'Clinic Hours', fontSize: 96, fontWeight: '800', fill: '#0F172A' }),
      makeRect({ id: slug + '-divider', name: 'Divider', left: 120, top: 300, width: 400, height: 6, fill: '#0EA5E9' }),
      makeText({ id: slug + '-weekday', name: 'Weekday', left: 120, top: 420, width: 1200, height: 60, text: 'Mon–Fri   7:30 AM – 7:00 PM', fontSize: 44, fontWeight: '600', fill: '#1E293B' }),
      makeText({ id: slug + '-sat', name: 'Saturday', left: 120, top: 540, width: 1200, height: 60, text: 'Saturday  9:00 AM – 4:00 PM', fontSize: 44, fontWeight: '600', fill: '#1E293B' }),
      makeText({ id: slug + '-sun', name: 'Sunday', left: 120, top: 660, width: 1200, height: 60, text: 'Sunday    Closed', fontSize: 44, fontWeight: '600', fill: '#64748B' }),
    ],
  },

  // -------- HOSPITALITY --------
  {
    name: 'Daily Specials',
    category: 'HOSPITALITY',
    description: 'Food + drink specials board for restaurants.',
    bg: '#1C1917',
    build: (slug) => [
      makeText({ id: slug + '-eyebrow', name: 'Eyebrow', left: 120, top: 140, width: 1680, height: 60, text: "TODAY'S MENU", fontSize: 36, fontWeight: '700', fill: '#FBBF24' }),
      makeText({ id: slug + '-title', name: 'Title', left: 120, top: 240, width: 1680, height: 140, text: 'Chef’s daily specials', fontSize: 88, fontWeight: '800' }),
      makeText({ id: slug + '-item1', name: 'Item 1', left: 120, top: 480, width: 1400, height: 60, text: 'Seared scallops · garlic butter', fontSize: 44, fill: '#FDE68A' }),
      makeText({ id: slug + '-price1', name: 'Price 1', left: 1540, top: 480, width: 260, height: 60, text: '$28', fontSize: 44, fontWeight: '700', fill: '#FBBF24', textAlign: 'right' }),
      makeText({ id: slug + '-item2', name: 'Item 2', left: 120, top: 600, width: 1400, height: 60, text: 'Braised short rib · red wine jus', fontSize: 44, fill: '#FDE68A' }),
      makeText({ id: slug + '-price2', name: 'Price 2', left: 1540, top: 600, width: 260, height: 60, text: '$34', fontSize: 44, fontWeight: '700', fill: '#FBBF24', textAlign: 'right' }),
    ],
  },
  {
    name: 'Welcome Guests',
    category: 'HOSPITALITY',
    description: 'Warm lobby greeting for hotels and resorts.',
    bg: '#134E4A',
    build: (slug) => [
      makeRect({ id: slug + '-band', name: 'Top band', left: 0, top: 0, width: 1920, height: 120, fill: '#0D9488' }),
      makeText({ id: slug + '-eyebrow', name: 'Eyebrow', left: 120, top: 240, width: 1680, height: 60, text: 'WELCOME', fontSize: 36, fontWeight: '700', fill: '#5EEAD4' }),
      makeText({ id: slug + '-title', name: 'Title', left: 120, top: 320, width: 1680, height: 180, text: 'Welcome, valued guests.', fontSize: 100, fontWeight: '800' }),
      makeText({ id: slug + '-body', name: 'Body', left: 120, top: 560, width: 1680, height: 120, text: 'Reception is open 24/7. Dial 0 from your room for assistance.', fontSize: 40, fill: '#CCFBF1' }),
      makeText({ id: slug + '-wifi', name: 'WiFi', left: 120, top: 840, width: 1680, height: 60, text: 'Guest WiFi: welcome-guest  ·  Pass: enjoy2026', fontSize: 34, fill: '#99F6E4' }),
    ],
  },
  {
    name: 'Concierge Info',
    category: 'HOSPITALITY',
    description: 'Quick-reference concierge board.',
    bg: '#0B0B10',
    build: (slug) => [
      makeText({ id: slug + '-title', name: 'Title', left: 120, top: 140, width: 1680, height: 120, text: 'Concierge', fontSize: 96, fontWeight: '800' }),
      makeRect({ id: slug + '-div', name: 'Divider', left: 120, top: 300, width: 400, height: 6, fill: '#F59E0B' }),
      makeText({ id: slug + '-row1', name: 'Restaurant', left: 120, top: 400, width: 1680, height: 60, text: 'Fine dining:  Mercato, 6:00–10:30 PM', fontSize: 40, fill: '#FBBF24' }),
      makeText({ id: slug + '-row2', name: 'Spa', left: 120, top: 500, width: 1680, height: 60, text: 'Spa & wellness:  Level 2, 9 AM–8 PM', fontSize: 40, fill: '#FBBF24' }),
      makeText({ id: slug + '-row3', name: 'Transport', left: 120, top: 600, width: 1680, height: 60, text: 'Airport shuttle:  Top of the hour, 5 AM–11 PM', fontSize: 40, fill: '#FBBF24' }),
      makeText({ id: slug + '-row4', name: 'Local', left: 120, top: 700, width: 1680, height: 60, text: 'Local tours:  Ask reception', fontSize: 40, fill: '#FBBF24' }),
    ],
  },

  // -------- EDUCATION --------
  {
    name: "Today's Schedule",
    category: 'EDUCATION',
    description: 'Period-by-period schedule board.',
    bg: '#1E1B4B',
    build: (slug) => [
      makeText({ id: slug + '-title', name: 'Title', left: 120, top: 120, width: 1680, height: 100, text: "Today's Schedule", fontSize: 80, fontWeight: '800' }),
      makeRect({ id: slug + '-div', name: 'Divider', left: 120, top: 240, width: 400, height: 6, fill: '#A78BFA' }),
      makeText({ id: slug + '-p1', name: 'Period 1', left: 120, top: 340, width: 1400, height: 60, text: 'Period 1  ·  Math  ·  Room 204', fontSize: 40, fill: '#E9D5FF' }),
      makeText({ id: slug + '-t1', name: 'Time 1', left: 1540, top: 340, width: 260, height: 60, text: '8:00', fontSize: 40, fontWeight: '700', fill: '#C4B5FD', textAlign: 'right' }),
      makeText({ id: slug + '-p2', name: 'Period 2', left: 120, top: 440, width: 1400, height: 60, text: 'Period 2  ·  Science  ·  Lab B', fontSize: 40, fill: '#E9D5FF' }),
      makeText({ id: slug + '-t2', name: 'Time 2', left: 1540, top: 440, width: 260, height: 60, text: '9:15', fontSize: 40, fontWeight: '700', fill: '#C4B5FD', textAlign: 'right' }),
    ],
  },
  {
    name: 'Campus Events',
    category: 'EDUCATION',
    description: 'Upcoming events board for lobbies.',
    bg: '#0F172A',
    build: (slug) => [
      makeText({ id: slug + '-eyebrow', name: 'Eyebrow', left: 120, top: 140, width: 1680, height: 60, text: 'THIS WEEK', fontSize: 36, fontWeight: '700', fill: '#FDE68A' }),
      makeText({ id: slug + '-title', name: 'Title', left: 120, top: 240, width: 1680, height: 140, text: 'Campus events', fontSize: 96, fontWeight: '800' }),
      makeText({ id: slug + '-ev1', name: 'Event 1', left: 120, top: 480, width: 1680, height: 60, text: 'Tue · Career fair  ·  Main hall', fontSize: 40, fill: '#F1F5F9' }),
      makeText({ id: slug + '-ev2', name: 'Event 2', left: 120, top: 580, width: 1680, height: 60, text: 'Thu · Jazz ensemble  ·  Auditorium', fontSize: 40, fill: '#F1F5F9' }),
      makeText({ id: slug + '-ev3', name: 'Event 3', left: 120, top: 680, width: 1680, height: 60, text: 'Sat · Open house  ·  Building 4', fontSize: 40, fill: '#F1F5F9' }),
    ],
  },
  {
    name: 'Library Hours',
    category: 'EDUCATION',
    description: 'Library opening hours board.',
    bg: '#1F2937',
    build: (slug) => [
      makeText({ id: slug + '-title', name: 'Title', left: 120, top: 140, width: 1680, height: 120, text: 'Library Hours', fontSize: 96, fontWeight: '800' }),
      makeRect({ id: slug + '-div', name: 'Divider', left: 120, top: 300, width: 400, height: 6, fill: '#FACC15' }),
      makeText({ id: slug + '-weekday', name: 'Weekday', left: 120, top: 420, width: 1200, height: 60, text: 'Mon–Fri   7:00 AM – 10:00 PM', fontSize: 44, fontWeight: '600', fill: '#E5E7EB' }),
      makeText({ id: slug + '-sat', name: 'Saturday', left: 120, top: 540, width: 1200, height: 60, text: 'Saturday  9:00 AM – 6:00 PM', fontSize: 44, fontWeight: '600', fill: '#E5E7EB' }),
      makeText({ id: slug + '-sun', name: 'Sunday', left: 120, top: 660, width: 1200, height: 60, text: 'Sunday    12:00 PM – 8:00 PM', fontSize: 44, fontWeight: '600', fill: '#E5E7EB' }),
    ],
  },

  // -------- EVENTS --------
  {
    name: 'Event Countdown',
    category: 'EVENTS',
    description: 'Big-number countdown for event displays.',
    bg: '#0B0B10',
    build: (slug) => [
      makeText({ id: slug + '-eyebrow', name: 'Eyebrow', left: 120, top: 140, width: 1680, height: 60, text: 'COUNTDOWN', fontSize: 36, fontWeight: '700', fill: '#F472B6' }),
      makeText({ id: slug + '-number', name: 'Number', left: 0, top: 280, width: 1920, height: 400, text: '03', fontSize: 400, fontWeight: '900', fill: '#F9FAFB', textAlign: 'center' }),
      makeText({ id: slug + '-days', name: 'Days label', left: 0, top: 720, width: 1920, height: 100, text: 'DAYS TO GO', fontSize: 72, fontWeight: '700', fill: '#F472B6', textAlign: 'center' }),
      makeText({ id: slug + '-footer', name: 'Footer', left: 0, top: 900, width: 1920, height: 60, text: 'See you at the keynote.', fontSize: 36, fill: '#A1A1AA', textAlign: 'center' }),
    ],
  },
  {
    name: 'Speaker Spotlight',
    category: 'EVENTS',
    description: 'Featured speaker card with bio area.',
    bg: '#111827',
    build: (slug) => [
      makeRect({ id: slug + '-photo', name: 'Photo placeholder', left: 120, top: 120, width: 600, height: 840, fill: '#374151' }),
      makeText({ id: slug + '-eyebrow', name: 'Eyebrow', left: 800, top: 160, width: 1000, height: 60, text: 'KEYNOTE SPEAKER', fontSize: 36, fontWeight: '700', fill: '#60A5FA' }),
      makeText({ id: slug + '-name', name: 'Name', left: 800, top: 240, width: 1000, height: 120, text: 'Dr. Ada Okoro', fontSize: 80, fontWeight: '800' }),
      makeText({ id: slug + '-role', name: 'Role', left: 800, top: 400, width: 1000, height: 60, text: 'Principal Research Engineer, Polaris Labs', fontSize: 36, fill: '#CBD5E1' }),
      makeText({ id: slug + '-bio', name: 'Bio', left: 800, top: 520, width: 1000, height: 280, text: 'Ada leads applied AI research across realtime systems. She will discuss building resilient inference pipelines at planetary scale.', fontSize: 32, fill: '#E5E7EB' }),
    ],
  },
  {
    name: 'Agenda',
    category: 'EVENTS',
    description: 'Session agenda grid.',
    bg: '#0F172A',
    build: (slug) => [
      makeText({ id: slug + '-title', name: 'Title', left: 120, top: 120, width: 1680, height: 120, text: 'Agenda', fontSize: 96, fontWeight: '800' }),
      makeRect({ id: slug + '-div', name: 'Divider', left: 120, top: 280, width: 400, height: 6, fill: '#38BDF8' }),
      makeText({ id: slug + '-s1', name: 'Session 1', left: 120, top: 380, width: 1400, height: 60, text: '9:00  ·  Welcome & keynote', fontSize: 44, fill: '#E0F2FE' }),
      makeText({ id: slug + '-s2', name: 'Session 2', left: 120, top: 480, width: 1400, height: 60, text: '10:30 ·  Workshop: realtime systems', fontSize: 44, fill: '#E0F2FE' }),
      makeText({ id: slug + '-s3', name: 'Session 3', left: 120, top: 580, width: 1400, height: 60, text: '12:00 ·  Lunch & networking', fontSize: 44, fill: '#E0F2FE' }),
      makeText({ id: slug + '-s4', name: 'Session 4', left: 120, top: 680, width: 1400, height: 60, text: '2:00  ·  Panel: the future of signage', fontSize: 44, fill: '#E0F2FE' }),
    ],
  },

  // -------- ANNOUNCEMENTS --------
  {
    name: 'General Notice',
    category: 'ANNOUNCEMENTS',
    description: 'Neutral-tone general notice.',
    bg: '#1E293B',
    build: (slug) => [
      makeText({ id: slug + '-eyebrow', name: 'Eyebrow', left: 120, top: 140, width: 1680, height: 60, text: 'NOTICE', fontSize: 36, fontWeight: '700', fill: '#93C5FD' }),
      makeText({ id: slug + '-title', name: 'Title', left: 120, top: 240, width: 1680, height: 180, text: 'Elevator maintenance on Thursday', fontSize: 80, fontWeight: '800' }),
      makeText({ id: slug + '-body', name: 'Body', left: 120, top: 520, width: 1680, height: 200, text: 'Elevator 2 will be out of service from 8:00 AM to 12:00 PM. Please use the stairs or Elevator 1.', fontSize: 42, fill: '#CBD5E1' }),
      makeText({ id: slug + '-footer', name: 'Footer', left: 120, top: 880, width: 1680, height: 60, text: 'Thank you for your patience.', fontSize: 32, fill: '#94A3B8' }),
    ],
  },
  {
    name: 'Emergency Alert',
    category: 'ANNOUNCEMENTS',
    description: 'High-attention emergency notice.',
    bg: '#7F1D1D',
    build: (slug) => [
      makeRect({ id: slug + '-band', name: 'Alert band', left: 0, top: 0, width: 1920, height: 160, fill: '#FECACA' }),
      makeText({ id: slug + '-eyebrow', name: 'Eyebrow', left: 0, top: 50, width: 1920, height: 80, text: 'EMERGENCY ALERT', fontSize: 60, fontWeight: '900', fill: '#7F1D1D', textAlign: 'center' }),
      makeText({ id: slug + '-title', name: 'Title', left: 120, top: 260, width: 1680, height: 200, text: 'Please evacuate calmly.', fontSize: 96, fontWeight: '800' }),
      makeText({ id: slug + '-body', name: 'Body', left: 120, top: 540, width: 1680, height: 200, text: 'Use the nearest stairwell. Do not use the elevators. Staff will direct you to the assembly point.', fontSize: 42, fill: '#FEE2E2' }),
    ],
  },
  {
    name: 'Important Update',
    category: 'ANNOUNCEMENTS',
    description: 'Mid-urgency update notice.',
    bg: '#78350F',
    build: (slug) => [
      makeRect({ id: slug + '-band', name: 'Strip', left: 0, top: 0, width: 1920, height: 120, fill: '#F59E0B' }),
      makeText({ id: slug + '-eyebrow', name: 'Eyebrow', left: 0, top: 40, width: 1920, height: 60, text: 'IMPORTANT UPDATE', fontSize: 44, fontWeight: '800', fill: '#111827', textAlign: 'center' }),
      makeText({ id: slug + '-title', name: 'Title', left: 120, top: 260, width: 1680, height: 180, text: 'Office closed Friday afternoon', fontSize: 80, fontWeight: '800' }),
      makeText({ id: slug + '-body', name: 'Body', left: 120, top: 520, width: 1680, height: 240, text: 'The office will close at 2:00 PM on Friday for our team offsite. Please plan accordingly and update your auto-responders.', fontSize: 40, fill: '#FEF3C7' }),
      makeText({ id: slug + '-footer', name: 'Footer', left: 120, top: 900, width: 1680, height: 60, text: 'Thank you.', fontSize: 32, fill: '#FDE68A' }),
    ],
  },
];

/** Deterministic slug per template, matching seed-templates.mjs (stable element ids). */
function slugFor(def: TemplateDefinition): string {
  return (
    def.category.toLowerCase() +
    '-' +
    def.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '')
  );
}

export class SeedSystemTemplates1720200000000 implements MigrationInterface {
  name = 'SeedSystemTemplates1720200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const def of TEMPLATE_DEFINITIONS) {
      // Check-then-insert keyed on the natural key (name, category). There is no
      // unique constraint on that pair (Decision #82 keeps the table simple), so
      // we cannot use ON CONFLICT; this guard makes re-runs / already-seeded DBs
      // a strict no-op without touching existing rows (preserving usage_count).
      const existing: Array<{ id: string }> = await queryRunner.query(
        `SELECT "id" FROM "design_templates"
          WHERE "name" = $1 AND "category" = $2 AND "is_system" = true
          LIMIT 1`,
        [def.name, def.category],
      );
      if (existing.length > 0) {
        continue;
      }

      const canvasData = buildDesignData(def.bg, def.build(slugFor(def)));
      await queryRunner.query(
        `INSERT INTO "design_templates"
            ("name", "description", "category", "thumbnail_url", "canvas_data",
             "width", "height", "is_system", "usage_count")
          VALUES ($1, $2, $3, NULL, $4::jsonb, $5, $6, true, 0)`,
        [
          def.name,
          def.description,
          def.category,
          JSON.stringify(canvasData),
          CANVAS_W,
          CANVAS_H,
        ],
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Remove ONLY the global system rows this migration is responsible for:
    // matched by catalog (name, category), is_system = true, no owning org.
    for (const def of TEMPLATE_DEFINITIONS) {
      await queryRunner.query(
        `DELETE FROM "design_templates"
          WHERE "name" = $1 AND "category" = $2
            AND "is_system" = true AND "organization_id" IS NULL`,
        [def.name, def.category],
      );
    }
  }
}
