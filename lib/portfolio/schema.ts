/**
 * Shared zod schema for the UGC Portfolio Maker public form.
 *
 * Used on both the client (react-hook-form resolver) and the server
 * (`POST /api/portfolio/submit`). This is the single source of truth for the
 * portfolio "brief" — the validated `formData` JSON stored on `Portfolio`.
 *
 * No `lib/prisma` import here on purpose: this module is bundled into the
 * client form, so it must stay free of server-only dependencies.
 */
import { z } from "zod";

// ─── URL helpers ─────────────────────────────────────────────────────────────

/**
 * A user-supplied URL that must be `http(s)`. `z.string().url()` alone accepts
 * `javascript:`, `data:`, `file:` etc. — dangerous once a URL is rendered as a
 * link in the generated static site or in an email. This enforces the scheme.
 */
const httpUrlSchema = (max = 512) =>
  z
    .string()
    .trim()
    .url()
    .max(max)
    .refine((u) => {
      try {
        const proto = new URL(u).protocol;
        return proto === "https:" || proto === "http:";
      } catch {
        return false;
      }
    }, "Must be an http(s) URL");

/** Hostname (case-insensitive) of a URL, or null if it cannot be parsed. */
function urlHost(u: string): string | null {
  try {
    return new URL(u).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** Allowed embed hosts for example video URLs — exact host or sub-host only. */
const VIDEO_HOSTS = ["tiktok.com", "instagram.com", "youtube.com", "youtu.be"];

// ─── Caps (referenced by the worker + UI counters) ───────────────────────────

export const PORTFOLIO_LIMITS = {
  maxNiches: 8,
  maxHandles: 8,
  maxMetricScreenshots: 20,
  maxViralScreenshots: 20,
  maxExampleVideoUrls: 12,
  maxBrands: 30,
  maxLifestylePhotos: 12,
  maxTestimonials: 8,
  feedbackMaxChars: 2000,
} as const;

// ─── Reserved slugs (never assignable as a subdomain label) ──────────────────

export const RESERVED_SLUGS = new Set<string>([
  "www",
  "app",
  "api",
  "admin",
  "media",
  "cdn",
  "mail",
  "ftp",
  "blog",
  "docs",
  "status",
  "portfolio-maker",
  "portfolio",
  "rippleugc",
  "ripple",
  "support",
  "help",
  "staging",
  "dev",
  "test",
]);

// ─── Sub-schemas ─────────────────────────────────────────────────────────────

/**
 * A reference to an asset already uploaded to S3 via the presigned-PUT flow.
 * The server re-validates that the storagePath belongs to this submission's
 * prefix before persisting.
 */
export const assetRefSchema = z.object({
  storagePath: z
    .string()
    .min(1)
    .max(512)
    .regex(/^portfolio-assets\//, "Asset path must be under portfolio-assets/"),
  mimeType: z.string().min(1).max(128),
  sizeBytes: z.number().int().positive().max(25 * 1024 * 1024), // 25 MB cap
  caption: z.string().max(280).optional(),
});
export type AssetRef = z.infer<typeof assetRefSchema>;

const socialHandleSchema = z.object({
  platform: z.enum(["TIKTOK", "INSTAGRAM", "YOUTUBE", "OTHER"]),
  handle: z.string().min(1).max(64),
  url: httpUrlSchema().optional(),
  followers: z.number().int().nonnegative().max(1_000_000_000).optional(),
});
export type SocialHandle = z.infer<typeof socialHandleSchema>;

const metricSchema = z.object({
  label: z.string().min(1).max(80), // e.g. "Total views"
  value: z.string().min(1).max(40), // e.g. "12.4M" — kept as a string for display fidelity
});
export type Metric = z.infer<typeof metricSchema>;

const brandSchema = z.object({
  /** Brand id from the admin `PortfolioBrand` library, if matched. */
  brandId: z.string().min(1).max(64).optional(),
  name: z.string().min(1).max(120),
  /** Creator-uploaded logo when the brand is not in the admin library. */
  customLogo: assetRefSchema.optional(),
  websiteUrl: httpUrlSchema().optional(),
});
export type PortfolioBrandRef = z.infer<typeof brandSchema>;

/**
 * Example video URL. The host must *be* (or be a sub-host of) an allowed
 * platform — a plain substring match (`/youtube\.com/`) is bypassable with
 * `https://evil.com/?u=youtube.com`, which would embed an attacker iframe.
 */
const videoUrlSchema = httpUrlSchema().refine((u) => {
  const host = urlHost(u);
  if (!host) return false;
  return VIDEO_HOSTS.some((d) => host === d || host.endsWith(`.${d}`));
}, "Must be a TikTok, Instagram or YouTube URL");

/**
 * A featured-work video. Every UGC portfolio researched labels each showcase
 * video with the brand it was made for and its organic view count — that
 * metadata is what makes the showcase a credibility proof, not just a reel.
 * `brand` and `viewCount` are optional so a bare link still works.
 */
const featuredVideoSchema = z.object({
  url: videoUrlSchema,
  /** Brand/client the video was made for, e.g. "TurboAI". */
  brand: z.string().trim().max(80).optional(),
  /** Display view count kept verbatim, e.g. "880k+" or "1.2M". */
  viewCount: z.string().trim().max(32).optional(),
});
export type FeaturedVideo = z.infer<typeof featuredVideoSchema>;

/**
 * A brand testimonial — a short quote attributed to a real contact at a brand
 * the creator worked with. `title` carries the role + company, e.g.
 * "Head of Growth @ SynqAI".
 */
const testimonialSchema = z.object({
  quote: z.string().trim().min(1).max(600),
  name: z.string().trim().min(1).max(80),
  title: z.string().trim().max(120).optional(),
});
export type Testimonial = z.infer<typeof testimonialSchema>;

// ─── Slug ────────────────────────────────────────────────────────────────────

export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, "Slug must be at least 3 characters")
  .max(40, "Slug must be at most 40 characters")
  .regex(
    /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/,
    "Slug may use lowercase letters, numbers and hyphens only",
  )
  .refine((s) => !RESERVED_SLUGS.has(s), "That name is reserved")
  .refine((s) => !s.includes("--"), "Slug cannot contain consecutive hyphens");

// ─── Top-level form ──────────────────────────────────────────────────────────

export const PortfolioFormSchema = z.object({
  // Step 1 — identity
  email: z.string().email("Enter a valid email").max(254),
  displayName: z.string().min(1, "Name is required").max(80),
  /** Preferred subdomain label. The server resolves collisions. */
  preferredSlug: slugSchema,
  tagline: z.string().max(160).optional(),
  bio: z.string().max(1200).optional(),
  location: z.string().max(120).optional(),

  // Step 2 — photos
  profilePic: assetRefSchema.optional(),
  lifestylePhotos: z
    .array(assetRefSchema)
    .max(PORTFOLIO_LIMITS.maxLifestylePhotos)
    .default([]),
  heroBackground: assetRefSchema.optional(),

  // Step 3 — niches
  niches: z
    .array(z.string().min(1).max(48))
    .min(1, "Pick at least one niche")
    .max(PORTFOLIO_LIMITS.maxNiches),

  // Step 4 — handles
  handles: z
    .array(socialHandleSchema)
    .min(1, "Add at least one handle")
    .max(PORTFOLIO_LIMITS.maxHandles),

  // Step 5 — metrics + screenshots
  metrics: z.array(metricSchema).max(12).default([]),
  metricScreenshots: z
    .array(assetRefSchema)
    .max(PORTFOLIO_LIMITS.maxMetricScreenshots)
    .default([]),

  // Step 6 — viral screenshots
  viralScreenshots: z
    .array(assetRefSchema)
    .max(PORTFOLIO_LIMITS.maxViralScreenshots)
    .default([]),

  // Step 7 — featured videos (each with optional brand + view count)
  featuredVideos: z
    .array(featuredVideoSchema)
    .max(PORTFOLIO_LIMITS.maxExampleVideoUrls)
    .default([]),

  // Step 8 — brands
  brands: z.array(brandSchema).max(PORTFOLIO_LIMITS.maxBrands).default([]),

  // Step 9 — testimonials
  testimonials: z
    .array(testimonialSchema)
    .max(PORTFOLIO_LIMITS.maxTestimonials)
    .default([]),

  // Step 10 — hero & aesthetic
  aesthetic: z
    .object({
      vibe: z
        .enum([
          "MINIMAL",
          "BOLD_EDITORIAL",
          "PLAYFUL",
          "LUXURY",
          "DARK_MODE",
          "VIBRANT",
        ])
        .default("BOLD_EDITORIAL"),
      primaryColor: z
        .string()
        .regex(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, "Must be a hex color")
        .optional(),
      accentColor: z
        .string()
        .regex(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, "Must be a hex color")
        .optional(),
      notes: z.string().max(800).optional(),
    })
    .default({ vibe: "BOLD_EDITORIAL" }),

  // Step 10 — contact
  contactEmail: z.string().email().max(254).optional(),
  calendarUrl: httpUrlSchema().optional(),
});

export type PortfolioFormValues = z.infer<typeof PortfolioFormSchema>;

/** Feedback schema for regenerate-with-feedback. */
export const regenerationFeedbackSchema = z.object({
  feedback: z
    .string()
    .trim()
    .min(4, "Tell us what to change")
    .max(PORTFOLIO_LIMITS.feedbackMaxChars),
});
export type RegenerationFeedback = z.infer<typeof regenerationFeedbackSchema>;

/**
 * Admin-only extension of the regeneration feedback schema.
 *
 * `forceFreshGenerate` bypasses the skill-output cache on the worker so a
 * skill-source bump (which the brief hash alone doesn't capture) can be
 * verified end-to-end on a one-off retry. The creator route deliberately
 * does NOT accept this — see admin regenerate route for the only call
 * site that surfaces it on the API.
 */
export const adminRegenerationFeedbackSchema = regenerationFeedbackSchema.extend({
  forceFreshGenerate: z.boolean().optional(),
});
export type AdminRegenerationFeedback = z.infer<
  typeof adminRegenerationFeedbackSchema
>;

/**
 * Collect every asset storagePath referenced anywhere in a validated brief.
 * Used by the submit route to persist `PortfolioAsset` rows and by the worker
 * to sign download URLs.
 */
export function collectAssetRefs(form: PortfolioFormValues): {
  kind:
    | "PROFILE_PIC"
    | "LIFESTYLE"
    | "METRIC_SCREENSHOT"
    | "VIRAL_SCREENSHOT"
    | "BRAND_LOGO"
    | "HERO_BG";
  ref: AssetRef;
}[] {
  const out: ReturnType<typeof collectAssetRefs> = [];
  if (form.profilePic) out.push({ kind: "PROFILE_PIC", ref: form.profilePic });
  if (form.heroBackground)
    out.push({ kind: "HERO_BG", ref: form.heroBackground });
  for (const ref of form.lifestylePhotos)
    out.push({ kind: "LIFESTYLE", ref });
  for (const ref of form.metricScreenshots)
    out.push({ kind: "METRIC_SCREENSHOT", ref });
  for (const ref of form.viralScreenshots)
    out.push({ kind: "VIRAL_SCREENSHOT", ref });
  for (const brand of form.brands) {
    if (brand.customLogo)
      out.push({ kind: "BRAND_LOGO", ref: brand.customLogo });
  }
  return out;
}
