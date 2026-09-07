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
import { isPortfolioAssetPath } from "./asset-paths";

// ─── URL helpers ─────────────────────────────────────────────────────────────

/**
 * A user-supplied URL that must be `http(s)`. `z.string().url()` alone accepts
 * `javascript:`, `data:`, `file:` etc. — dangerous once a URL is rendered as a
 * link in the generated static site or in an email. This enforces the scheme.
 *
 * Exported for reuse anywhere else a user-supplied URL is later rendered as a
 * link (e.g. lib/community/roadmap-step-fields.ts) — no server-only deps here,
 * so exporting doesn't affect this module's client-bundle-safety.
 */
export const httpUrlSchema = (max = 512) =>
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

// ─── Caps (referenced by the worker + UI counters) ───────────────────────────

export const PORTFOLIO_LIMITS = {
  maxNiches: 8,
  maxHandles: 8,
  maxMetricScreenshots: 20,
  maxViralScreenshots: 20,
  // Example videos share the "best work" showcase with viral screenshots.
  // Capped lower than screenshots because each clip is a heavy self-hosted
  // file baked into the static bundle + downloaded per job by the worker.
  maxExampleVideos: 6,
  maxBrands: 30,
  maxLifestylePhotos: 12,
  maxTestimonials: 8,
  feedbackMaxChars: 2000,
  // Connected Instagram/TikTok accounts that may feed the live Example-UGC
  // pick. Mirrors maxHandles — nobody showcases more than 8 accounts.
  maxLiveExampleAccounts: 8,
} as const;

/** Max bytes for an uploaded example-video clip — mirrors the upload route. */
export const EXAMPLE_VIDEO_MAX_BYTES = 100 * 1024 * 1024; // 100 MB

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

// ─── Video category (portfolio-display only) ─────────────────────────────────

/**
 * How a showcase video is sorted into the PUBLISHED portfolio's grouped
 * sections. PURELY a portfolio-display concept — it is NOT tied to the app's
 * engagement-bot / warm-up features (per the owner). Applies to BOTH manual
 * uploads (viral screenshots + example-video clips) and the linked
 * connected-account videos.
 *
 *   - NORMAL    — default. Feeds the "Normal" showcase (top-5 by view count).
 *   - ENGAGEMENT — rendered in the dedicated "Engagement" section.
 *   - EXAMPLE    — rendered in the dedicated "Example UGC" section.
 *   - WARMUP     — an ORGANIZATIONAL label only; never published as a section.
 *
 * The field is ADDITIVE + OPTIONAL with NORMAL as the effective default: an
 * omitted `category` means NORMAL. Omitting it (rather than defaulting to a
 * literal "NORMAL") is deliberate — a portfolio that never categorizes keeps
 * its stored `formData` (and the worker's brief hash) byte-identical to the
 * pre-categorization shape. Mirrors how `brand` / `viewCount` / `liveExamples`
 * are optional + omitted.
 */
export const PORTFOLIO_VIDEO_CATEGORIES = [
  "NORMAL",
  "ENGAGEMENT",
  "EXAMPLE",
  "WARMUP",
] as const;

export const portfolioVideoCategorySchema = z.enum(
  PORTFOLIO_VIDEO_CATEGORIES,
);
export type PortfolioVideoCategory = z.infer<
  typeof portfolioVideoCategorySchema
>;

/** The effective default when a video carries no explicit category. */
export const DEFAULT_VIDEO_CATEGORY: PortfolioVideoCategory = "NORMAL";

// ─── Sub-schemas ─────────────────────────────────────────────────────────────

/**
 * A reference to an asset already uploaded to S3 via the presigned-PUT flow.
 * The server re-validates that the storagePath belongs to this submission's
 * prefix before persisting.
 */
export const assetRefSchema = z.object({
  // TIGHTENED 2026-08-28. This was `regex(/^portfolio-assets\//)` — a bare
  // prefix test, which `portfolio-assets/../community-courses/<victim>/x.mp4`
  // satisfies. Every org shares one bucket and this value ends up in
  // `PortfolioAsset.storagePath` (and, via `customLogo`, in
  // `PortfolioBrand.logoPath`), both of which are later handed to
  // `createSignedDownloadUrl`/`getPublicUrl` — so the prefix has to be the
  // WHOLE key, not its first segment. `isPortfolioAssetPath` pins the
  // remainder to exactly `<cuid2>.<ext>`; see lib/portfolio/asset-paths.ts for
  // the residual this does NOT close (the namespace is flat, so shape is not
  // ownership).
  storagePath: z
    .string()
    .min(1)
    .max(512)
    .refine(isPortfolioAssetPath, "Asset path must be under portfolio-assets/"),
  mimeType: z.string().min(1).max(128),
  sizeBytes: z.number().int().positive().max(25 * 1024 * 1024), // 25 MB cap
  caption: z.string().max(280).optional(),
  /**
   * Brand/client this asset was created for, e.g. "TurboAI". Only meaningful
   * for VIRAL_SCREENSHOT kind — surfaced by the creator form's viral step so
   * each viral image can be tagged with the brand it was made for. The
   * scaffold's BrandBreakdown derives per-brand result rows from these tags.
   * `optional` so non-viral asset kinds carry no value.
   */
  brand: z.string().trim().max(80).optional(),
  /**
   * Organic view count for this asset, kept verbatim as a display string
   * (e.g. "880k+" or "1.2M"). Only meaningful for VIRAL_SCREENSHOT kind —
   * the scaffold's ExampleUGC section renders it as a sub-caption below the
   * thumbnail so the showcase reads as credibility proof, not a gallery.
   * Capped at 32 chars to match the previous featuredVideo viewCount cap.
   */
  viewCount: z.string().trim().max(32).optional(),
  /**
   * Portfolio-display CATEGORY for the showcase grouping. Only meaningful for
   * the "best work" video kinds (VIRAL_SCREENSHOT + EXAMPLE_VIDEO) — see
   * {@link portfolioVideoCategorySchema}. OPTIONAL + OMITTED on purpose:
   * omitted ⇒ NORMAL (the effective default), so a portfolio that never
   * categorizes keeps its stored formData byte-identical to the
   * pre-categorization shape (preserving the worker's brief hash). Other asset
   * kinds carry no value.
   */
  category: portfolioVideoCategorySchema.optional(),
});
export type AssetRef = z.infer<typeof assetRefSchema>;

/**
 * A reference to an uploaded EXAMPLE_VIDEO clip for the "best work" showcase.
 *
 * Same shape as {@link assetRefSchema} — the `brand` and `viewCount` tags are
 * reused so a clip can be tagged with the brand it was made for and its
 * organic reach — but with a video mime constraint and the larger
 * {@link EXAMPLE_VIDEO_MAX_BYTES} ceiling. Self-hosted files only: the
 * generated portfolio plays them with a native <video>, never a social embed.
 */
export const videoAssetRefSchema = assetRefSchema.extend({
  mimeType: z
    .string()
    .min(1)
    .max(128)
    .regex(
      /^video\/(mp4|quicktime|webm)$/,
      "Must be an MP4, MOV or WebM video",
    ),
  sizeBytes: z
    .number()
    .int()
    .positive()
    .max(EXAMPLE_VIDEO_MAX_BYTES, "Video exceeds the 100 MB limit"),
});
export type VideoAssetRef = z.infer<typeof videoAssetRefSchema>;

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

  // Step 6 — viral screenshots (each with optional brand + view count caption)
  //
  // Replaces the legacy "Featured work" video step. UGC creator portfolios
  // researched all show their best content as proof images with per-image view
  // counts — no social-media embeds, no post URLs. Each viral screenshot can
  // optionally carry the brand it was made for (so BrandBreakdown can derive
  // per-brand result rows) and an organic view-count display string (rendered
  // as a sub-caption in the scaffold's ExampleUGC section).
  viralScreenshots: z
    .array(assetRefSchema)
    .max(PORTFOLIO_LIMITS.maxViralScreenshots)
    .default([]),

  // Step 6b — example videos (self-hosted clips, each with optional brand +
  // view count). Shares the generated "best work" section with viral
  // screenshots: the scaffold merges VIRAL_SCREENSHOT + EXAMPLE_VIDEO assets
  // into one content-count-aware grid, rendering a native <video> for clips
  // and an <img> for screenshots. No social embeds — uploaded files only.
  exampleVideos: z
    .array(videoAssetRefSchema)
    .max(PORTFOLIO_LIMITS.maxExampleVideos)
    .default([]),

  // Step 6c — connected-account selection for LIVE example videos.
  //
  // Optional and OMITTED (not defaulted) on purpose: a manual portfolio's
  // stored formData must keep parsing to exactly the same JSON as before this
  // feature existed — the worker's brief hash (and therefore the skill-output
  // cache + byte-identical rebuilds) depends on it.
  //
  // The ids are ConnectedAccount ids belonging to the SIGNED-IN Ripple user.
  // The submit route re-validates ownership server-side (session-scoped) and
  // persists the selection onto dedicated Portfolio columns — the selection
  // is intentionally NOT stored inside formData (one source of truth), so
  // the server strips this field before persisting the form JSON.
  liveExamples: z
    .object({
      // OPTIONAL on purpose: the live SELECTION (account ids) is persisted on
      // dedicated Portfolio columns, NOT in formData — so the STORED copy of
      // `liveExamples` carries ONLY `categories` and no `accountIds`. The form
      // POST still sends `accountIds` (the picker only sets the key when ≥1 is
      // chosen), and the submit route validates the selection from it. Re-
      // parsing a stored brief (no accountIds) must therefore still succeed.
      accountIds: z
        .array(z.string().min(1).max(64))
        .max(PORTFOLIO_LIMITS.maxLiveExampleAccounts)
        .optional(),
      /**
       * Per-video CATEGORY overrides for the linked connected-account videos,
       * keyed by PlatformPost id (the `postId` the live pick + preview share).
       * A linked video the creator never re-categorizes is NOT present in this
       * map ⇒ it defaults to NORMAL. The key itself is OPTIONAL + OMITTED when
       * empty so a portfolio that never categorizes a linked video keeps its
       * stored selection byte-identical. NORMAL entries are dropped before
       * persisting (only non-default categories are stored) for the same
       * byte-identity reason.
       *
       * Unlike `accountIds` (persisted on dedicated Portfolio columns), this
       * map IS kept inside the stored formData: the worker's `buildBrief`
       * re-parses formData and applies it to the freshly-picked live videos at
       * build time. Stale ids (a post no longer in the top pick) are simply
       * ignored — never a way to surface another creator's content.
       */
      categories: z
        .record(z.string().min(1).max(64), portfolioVideoCategorySchema)
        .optional(),
    })
    .optional(),

  // Step 7 — brands
  brands: z.array(brandSchema).max(PORTFOLIO_LIMITS.maxBrands).default([]),

  // Step 8 — testimonials
  testimonials: z
    .array(testimonialSchema)
    .max(PORTFOLIO_LIMITS.maxTestimonials)
    .default([]),

  // Step 9 — hero & aesthetic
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

  // ─── Marketplace profile curation ──────────────────────────────────────────
  //
  // The creator's hand-picked selection/ordering for their PUBLIC marketplace
  // profile (the listed /creators/[slug] view) AND the generated portfolio
  // site's live sections. Like `liveExamples`, this is OPTIONAL and OMITTED
  // (not defaulted) so a portfolio that never curated keeps parsing to the exact
  // same formData JSON — preserving the worker's brief-hash stability (byte-
  // identical rebuilds + skill-output cache).
  //
  // The ids reference the creator's OWN live entities (their PlatformPosts /
  // ConnectedAccounts). `buildCreatorProfile` re-validates ownership server-side
  // before honoring them, so a stale or tampered id is silently ignored — never
  // a way to surface another creator's content. Empty arrays mean "fall back to
  // the top-by-metric default ordering".
  profileCuration: z
    .object({
      // PlatformPost ids to feature as top videos, in display order.
      featuredPostIds: z
        .array(z.string().min(1).max(64))
        .max(12)
        .default([]),
      // ConnectedAccount ids to feature as top accounts, in display order.
      featuredAccountIds: z
        .array(z.string().min(1).max(64))
        .max(PORTFOLIO_LIMITS.maxHandles)
        .default([]),
      // Brand keys (formData.brands entry brandId or name) to feature, ordered.
      featuredBrandIds: z
        .array(z.string().min(1).max(120))
        .max(PORTFOLIO_LIMITS.maxBrands)
        .default([]),
    })
    .optional(),

  // Optional. Omitted when the creator never toggled public stats/charts
  // so a never-touched brief stays byte-identical.
  profileDisplay: z
    .object({
      stats: z
        .object({
          totalViews: z.boolean().default(true),
          campaignViews: z.boolean().default(true),
          videos: z.boolean().default(true),
          followers: z.boolean().default(true),
          engagement: z.boolean().default(true),
        })
        .default({
          totalViews: true,
          campaignViews: true,
          videos: true,
          followers: true,
          engagement: true,
        }),
      charts: z
        .object({
          viewsOverTime: z.boolean().default(true),
          engagement: z.boolean().default(true),
          dealViews: z.boolean().default(true),
          platformViews: z.boolean().default(true),
          platformVideos: z.boolean().default(true),
          viewDistribution: z.boolean().default(true),
        })
        .default({
          viewsOverTime: true,
          engagement: true,
          dealViews: true,
          platformViews: true,
          platformVideos: true,
          viewDistribution: true,
        }),
    })
    .optional(),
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
 * `forceFreshGenerate` bypasses the skill-output cache on the worker.
 * The cache key now includes a hash of every seeded SKILL.md (see
 * `computeSkillSourceHash`), so a skill-source change auto-invalidates
 * cache without needing this flag. The flag is preserved for cases
 * where the SKILL.md content is unchanged but the operator still wants
 * a clean re-run — typically for debugging or deterministic-output
 * verification. The creator route deliberately does NOT accept this —
 * see admin regenerate route for the only call site that surfaces it
 * on the API.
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
    | "EXAMPLE_VIDEO"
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
  for (const ref of form.exampleVideos)
    out.push({ kind: "EXAMPLE_VIDEO", ref });
  for (const brand of form.brands) {
    if (brand.customLogo)
      out.push({ kind: "BRAND_LOGO", ref: brand.customLogo });
  }
  return out;
}
