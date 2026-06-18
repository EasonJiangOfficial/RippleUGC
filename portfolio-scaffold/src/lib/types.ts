/**
 * TypeScript mirror of `brief.json` — the contract the portfolio worker
 * (`worker/portfolio.ts` → `lib/portfolio/brief.ts`) hands to the
 * `/ugc-portfolio-maker` skill.
 *
 * Keep this in lockstep with:
 *   - `lib/portfolio/schema.ts`  (the zod source of truth in the main app)
 *   - `lib/portfolio/brief.ts`   (the `PortfolioBrief` interface)
 *   - `brief.schema.json`        (the JSON Schema the skill validates against)
 *
 * The skill reads `brief.json` at build time (NOT at runtime — this is a
 * static site) to compose the page. The on-disk asset files referenced here
 * live in `assets/` next to `brief.json`.
 */

export type AssetKind =
  | "PROFILE_PIC"
  | "LIFESTYLE"
  | "METRIC_SCREENSHOT"
  | "VIRAL_SCREENSHOT"
  | "EXAMPLE_VIDEO"
  | "BRAND_LOGO"
  | "HERO_BG"
  // Build-time snapshot thumbnail of a top connected-account video (live
  // Example UGC). Brief-only kind — carries `brand` + `viewCount` like the
  // other showcase kinds so deriveBrandBreakdown can include live work.
  | "LIVE_EXAMPLE";

export interface BriefAsset {
  id: string;
  kind: AssetKind;
  /** Filename inside `assets/` the worker downloaded the asset to. */
  localFile: string;
  /** Short-lived signed URL — prefer `localFile` for the static build. */
  signedUrl: string;
  mimeType: string;
  caption: string | null;
  /**
   * Brand/client this asset was created for. Only meaningful for
   * VIRAL_SCREENSHOT — BrandBreakdown groups viral assets by brand to derive
   * per-brand result rows. Null on every other kind.
   */
  brand: string | null;
  /**
   * Organic view-count display string, kept verbatim (e.g. "880k+" or "1.2M").
   * Only meaningful for VIRAL_SCREENSHOT — the ExampleUGC section renders it
   * as a sub-caption below the thumbnail. Null on every other kind.
   */
  viewCount: string | null;
  sortOrder: number;
}

export type SocialPlatform = "TIKTOK" | "INSTAGRAM" | "YOUTUBE" | "OTHER";

export interface SocialHandle {
  platform: SocialPlatform;
  handle: string;
  url?: string;
  followers?: number;
}

export interface Metric {
  /** e.g. "Total views". */
  label: string;
  /** Display string kept verbatim, e.g. "12.4M". */
  value: string;
}

export interface PortfolioBrandRef {
  /** Admin `PortfolioBrand` id when matched to the library. */
  brandId?: string;
  name: string;
  websiteUrl?: string;
}

export interface Testimonial {
  /** The quote text. */
  quote: string;
  /** Who said it. */
  name: string;
  /** Role + company, e.g. "Head of Growth @ SynqAI". */
  title?: string;
}

export type AestheticVibe =
  | "MINIMAL"
  | "BOLD_EDITORIAL"
  | "PLAYFUL"
  | "LUXURY"
  | "DARK_MODE"
  | "VIBRANT";

export interface Aesthetic {
  vibe: AestheticVibe;
  /** Hex (#rgb or #rrggbb). The skill converts these to RGB triplets in tokens.css. */
  primaryColor?: string;
  accentColor?: string;
  notes?: string;
}

export interface PortfolioForm {
  email: string;
  displayName: string;
  preferredSlug: string;
  tagline?: string;
  bio?: string;
  location?: string;
  niches: string[];
  handles: SocialHandle[];
  metrics: Metric[];
  brands: PortfolioBrandRef[];
  /** Short quotes from brand contacts the creator has worked with. */
  testimonials: Testimonial[];
  aesthetic: Aesthetic;
  contactEmail?: string;
  calendarUrl?: string;
}

export interface TrialInfo {
  /** ISO 8601 string, or null when the portfolio is already paid. */
  trialEndsAt: string | null;
  isPaid: boolean;
  /**
   * Where the "Keep this site live" button points.
   *
   * Set to a Ripple-side relay URL (`/portfolio/<id>/keep`) that authenticates
   * the creator and forwards to Stripe Checkout. The deployed portfolio is a
   * public static site, so we never bake a magic-link token into the HTML —
   * the relay verifies ownership server-side before creating a session.
   *
   * Null when the portfolio is already paid (no upgrade needed) or when the
   * brief was generated without an upgrade URL (legacy regen) — in that case
   * the banner falls back to the marketing page.
   */
  upgradeUrl?: string | null;
}

/** One live example tile snapshot baked into the brief at build time. */
export interface LiveExampleItem {
  /** PlatformPost id — the hydration key the live endpoint also serves. */
  id: string;
  platform: "INSTAGRAM" | "TIKTOK";
  /** Brand the post was made for, or null for organic posts. */
  brand: string | null;
  /** Compact view-count display string, e.g. "1.2M". */
  viewCount: string;
  caption: string | null;
  /** Snapshot thumbnail filename inside `assets/` (a LIVE_EXAMPLE asset). */
  localFile: string;
}

/**
 * Account-driven live example videos. Present ONLY when the creator opted
 * into connected-account examples — manual briefs omit the key entirely.
 * `items` is the build-time snapshot; `endpoint` is the public tokenized
 * live-data URL `ExampleUGC.astro` re-hydrates from client-side (falling
 * back to the baked snapshot when the fetch fails).
 */
export interface LiveExamplesInfo {
  endpoint: string;
  items: LiveExampleItem[];
}

/**
 * Portfolio-display CATEGORY a showcase video is sorted into.
 *
 *   - NORMAL     — default. Feeds the "Normal" showcase (top-5 by view count).
 *   - ENGAGEMENT — rendered in the dedicated "Engagement" section.
 *   - EXAMPLE    — rendered in the dedicated "Example UGC" section.
 *   - WARMUP     — an ORGANIZATIONAL label only; NEVER published as a section.
 *
 * PURELY a portfolio-display concept (not tied to any engagement/warm-up app
 * feature).
 */
export type VideoCategory = "NORMAL" | "ENGAGEMENT" | "EXAMPLE" | "WARMUP";

export interface PortfolioBrief {
  schemaVersion: 1;
  portfolioId: string;
  slug: string;
  briefVersion: number;
  /** Set ONLY on regeneration runs — the skill applies only this feedback. */
  feedback: string | null;
  form: PortfolioForm;
  assets: BriefAsset[];
  /** Present ONLY for live-example portfolios. See {@link LiveExamplesInfo}. */
  liveExamples?: LiveExamplesInfo;
  /**
   * Per-video CATEGORY overrides keyed by the showcase tile's stable id —
   * a manual asset's `BriefAsset.id` (VIRAL_SCREENSHOT / EXAMPLE_VIDEO) or a
   * live tile's `LiveExampleItem.id` (the post id).
   *
   * ONLY non-default (non-NORMAL) entries appear; a NORMAL video is never
   * listed. The whole key is ABSENT when nothing is categorized — in that case
   * the scaffold renders EXACTLY the classic single Example-UGC showcase (a
   * manual brief's output must stay byte-identical to a pre-categorization
   * generation). When present, the scaffold splits the showcase into the three
   * published groupings (Normal top-5, Engagement, Example UGC) and drops
   * WARMUP-labelled tiles from the published page entirely.
   */
  videoCategories?: Record<string, VideoCategory>;
  trial: TrialInfo;
}

/**
 * Resolve a showcase tile's effective category from the brief's
 * `videoCategories` map. An id not present in the map (or an absent map) ⇒
 * NORMAL, the effective default. Use this everywhere a tile's category is read
 * so the "omitted = NORMAL" contract is honored in one place.
 */
export function categoryForTile(
  videoCategories: Record<string, VideoCategory> | undefined,
  id: string | null | undefined,
): VideoCategory {
  if (!videoCategories || !id) return "NORMAL";
  return videoCategories[id] ?? "NORMAL";
}
