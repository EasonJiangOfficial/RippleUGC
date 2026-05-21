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
  exampleVideoUrls: string[];
  brands: PortfolioBrandRef[];
  aesthetic: Aesthetic;
  contactEmail?: string;
  calendarUrl?: string;
}

export interface TrialInfo {
  /** ISO 8601 string, or null when the portfolio is already paid. */
  trialEndsAt: string | null;
  isPaid: boolean;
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
