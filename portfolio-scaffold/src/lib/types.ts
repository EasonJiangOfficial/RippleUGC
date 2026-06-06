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
  | "HERO_BG";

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

export interface PortfolioBrief {
  schemaVersion: 1;
  portfolioId: string;
  slug: string;
  briefVersion: number;
  /** Set ONLY on regeneration runs — the skill applies only this feedback. */
  feedback: string | null;
  form: PortfolioForm;
  assets: BriefAsset[];
  trial: TrialInfo;
}
