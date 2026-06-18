/**
 * Builds the `brief.json` the generation worker hands to the
 * `/ugc-portfolio-maker` skill.
 *
 * The brief is the validated form merged with short-lived signed S3 URLs for
 * every uploaded asset, plus resolved admin brand-logo URLs. The skill reads
 * this file plus the downloaded `assets/` directory — it never touches the DB.
 */
import type { Portfolio, PortfolioAsset, PortfolioBrand } from "@prisma/client";
import { createSignedDownloadUrl } from "@/lib/storage";
import {
  PortfolioFormSchema,
  type PortfolioFormValues,
  type PortfolioVideoCategory,
} from "@/lib/portfolio/schema";
import {
  buildLiveExamplesUrl,
  type LiveExamplePick,
} from "@/lib/portfolio/live-examples";

/** Signed-URL lifetime for assets the worker downloads (2 hours). */
const ASSET_URL_TTL_SEC = 2 * 60 * 60;

/** Production fallback if NEXTAUTH_URL is not set in the worker env. */
const RIPPLE_DEFAULT_BASE_URL = "https://rippleugc.com";

/**
 * Build the Ripple-side `/portfolio/<id>/keep` URL the deployed static
 * portfolio's TrialCountdownBanner points at. The relay page on Ripple side
 * verifies portfolio ownership (via email confirmation — the public static
 * site cannot carry a magic-link token without leaking it to anyone viewing
 * the portfolio) and then creates a Stripe Checkout session.
 *
 * Exported so tests can pin the URL shape without booting the worker.
 */
export function buildKeepLiveUrl(
  portfolioId: string,
  baseUrl: string = process.env.NEXTAUTH_URL ?? RIPPLE_DEFAULT_BASE_URL,
): string {
  // Strip a trailing slash defensively — `NEXTAUTH_URL` should not carry one,
  // but a stray value should never produce `https://host//portfolio/...`.
  const base = baseUrl.replace(/\/+$/, "");
  return `${base}/portfolio/${encodeURIComponent(portfolioId)}/keep`;
}

/**
 * Brief-side asset kind. Extends the DB enum with `LIVE_EXAMPLE` — the
 * build-time snapshot thumbnails of the creator's top connected-account
 * videos. These are BRIEF-only assets (downloaded from the platform CDN by
 * the worker, baked into the static site's `public/assets/`); they are never
 * persisted as `PortfolioAsset` rows, so the DB enum stays untouched.
 */
export type BriefAssetKind = PortfolioAsset["kind"] | "LIVE_EXAMPLE";

export interface BriefAsset {
  id: string;
  kind: BriefAssetKind;
  /** Local filename the worker writes the download to (inside `assets/`). */
  localFile: string;
  signedUrl: string;
  mimeType: string;
  caption: string | null;
  /**
   * Brand/client this asset was created for, e.g. "TurboAI". Meaningful for
   * VIRAL_SCREENSHOT and EXAMPLE_VIDEO kinds — the scaffold's BrandBreakdown
   * groups these assets by brand to derive per-brand result rows. Null on
   * other kinds.
   */
  brand: string | null;
  /**
   * Organic view-count display string for this asset, kept verbatim
   * (e.g. "880k+" or "1.2M"). Meaningful for VIRAL_SCREENSHOT and
   * EXAMPLE_VIDEO kinds — the scaffold's ExampleUGC section renders it as a
   * sub-caption. Null on other kinds.
   */
  viewCount: string | null;
  sortOrder: number;
}

/** One live example tile baked into the brief at build time. */
export interface LiveExampleBriefItem {
  /** PlatformPost row id — the hydration key the live endpoint also serves. */
  id: string;
  platform: "INSTAGRAM" | "TIKTOK";
  /** Brand the post was made for, or null for organic posts. */
  brand: string | null;
  /** Compact view-count display string, e.g. "1.2M". */
  viewCount: string;
  caption: string | null;
  /** Snapshot thumbnail inside `assets/` (a LIVE_EXAMPLE brief asset). */
  localFile: string;
}

/**
 * Account-driven live example videos. Present ONLY when the creator opted
 * into connected-account examples — manual portfolios omit the key entirely
 * so their brief JSON (and brief hash) is byte-identical to the
 * pre-live-examples shape.
 *
 * `items` is the BUILD-TIME snapshot (correct static HTML at deploy + for
 * crawlers); `endpoint` is the public tokenized live-data URL the deployed
 * ExampleUGC section re-hydrates from so refreshed view counts show up
 * WITHOUT a rebuild. No timestamp is carried here on purpose — it would
 * change the brief hash on every run even when the pick itself is stable.
 */
export interface LiveExamplesBrief {
  endpoint: string;
  items: LiveExampleBriefItem[];
}

export interface PortfolioBrief {
  schemaVersion: 1;
  portfolioId: string;
  slug: string;
  briefVersion: number;
  /** Set only for REGENERATION runs — the skill applies *only* this feedback. */
  feedback: string | null;
  form: PortfolioFormValues;
  assets: BriefAsset[];
  /**
   * Present ONLY for portfolios with a saved connected-account selection.
   * Omitted (never null) on manual portfolios — see {@link LiveExamplesBrief}.
   */
  liveExamples?: LiveExamplesBrief;
  /**
   * Per-video CATEGORY overrides for the showcase grouping, keyed by the tile's
   * stable id — a manual asset's `BriefAsset.id` (VIRAL_SCREENSHOT /
   * EXAMPLE_VIDEO) or a live tile's `LiveExampleBriefItem.id` (the post id).
   *
   * ONLY non-default (non-NORMAL) entries appear here; a NORMAL video is never
   * listed (it is the default). The whole key is OMITTED when nothing is
   * categorized — so a portfolio that never categorizes keeps its brief
   * byte-identical to the pre-categorization shape (stable brief hash → cache
   * hits → byte-identical rebuilds). The scaffold groups the showcase tiles
   * with this map (absent ⇒ everything NORMAL ⇒ the classic single showcase).
   */
  videoCategories?: Record<string, PortfolioVideoCategory>;
  /** Trial banner data baked into the static site. */
  trial: {
    trialEndsAt: string | null;
    isPaid: boolean;
    /**
     * Where the static portfolio's "Keep this site live" button points.
     *
     * Resolves to a Ripple-side relay (`/portfolio/<id>/keep`) that
     * authenticates the creator (email confirmation — the public static
     * site cannot carry a magic-link token safely) and forwards to Stripe
     * Checkout. Null only when isPaid is true (no upgrade needed).
     */
    upgradeUrl: string | null;
  };
}

function fileExtFor(mimeType: string): string {
  if (mimeType.includes("png")) return "png";
  if (mimeType.includes("webp")) return "webp";
  if (mimeType.includes("gif")) return "gif";
  if (mimeType.includes("svg")) return "svg";
  // EXAMPLE_VIDEO clips — the localFile extension must match the real media
  // type or the scaffold's <video src> would point at a mislabeled file.
  if (mimeType.includes("mp4")) return "mp4";
  if (mimeType.includes("quicktime")) return "mov";
  if (mimeType.includes("webm")) return "webm";
  return "jpg";
}

/**
 * Assemble the brief. Signs a download URL for every asset. The form JSON is
 * re-parsed through the zod schema as a defensive check — the stored
 * `formData` should already be valid, but the worker must never trust it
 * blindly.
 */
export async function buildBrief(params: {
  portfolio: Portfolio;
  assets: PortfolioAsset[];
  /** Resolved admin brand-logo paths, keyed by brand id. */
  adminBrands: Pick<PortfolioBrand, "id" | "name" | "logoPath">[];
  feedback?: string | null;
  /**
   * CURRENT top connected-account videos (already picked by
   * `getLiveExamplesForPortfolio`). The worker resolves these fresh on every
   * build so the snapshot is never stale. Omit / null / empty for manual
   * portfolios — the brief then carries NO live-examples key and stays
   * byte-identical to the legacy shape.
   */
  liveExamples?: LiveExamplePick[] | null;
}): Promise<PortfolioBrief> {
  const { portfolio, assets, feedback } = params;

  // Parse the stored formData through the current schema. Zod silently
  // STRIPS unknown keys (default object behaviour), which is what we want
  // for legacy `Portfolio.formData` rows that still carry a `featuredVideos`
  // array from before that step was removed in the design-elevation pass.
  // The legacy field is dropped on read; the brand/viewCount metadata it
  // carried is NOT migrated to viral assets — creators with pre-elevation
  // portfolios re-enter that data on the new viral step when they
  // regenerate. This is intentional: the old field was URL-keyed (no asset
  // upload), so there is no canonical way to map it to a per-asset record.
  const form = PortfolioFormSchema.parse(portfolio.formData);

  const briefAssets: BriefAsset[] = await Promise.all(
    assets.map(async (asset) => {
      const ext = fileExtFor(asset.mimeType);
      const localFile = `${asset.kind.toLowerCase()}-${asset.id}.${ext}`;
      const signedUrl = await createSignedDownloadUrl(
        asset.storagePath,
        ASSET_URL_TTL_SEC,
      );
      return {
        id: asset.id,
        kind: asset.kind,
        localFile,
        signedUrl,
        mimeType: asset.mimeType,
        caption: asset.caption,
        brand: asset.brand ?? null,
        viewCount: asset.viewCount ?? null,
        sortOrder: asset.sortOrder,
      };
    }),
  );

  // Sign admin brand logos too — admin logos live in S3 under the same bucket.
  const adminBrandAssets: BriefAsset[] = await Promise.all(
    params.adminBrands.map(async (brand, idx) => {
      const signedUrl = await createSignedDownloadUrl(
        brand.logoPath,
        ASSET_URL_TTL_SEC,
      );
      return {
        id: `brand-${brand.id}`,
        kind: "BRAND_LOGO" as const,
        localFile: `brand-logo-${brand.id}.png`,
        signedUrl,
        mimeType: "image/png",
        caption: brand.name,
        // BRAND_LOGO assets never carry creator-supplied brand/viewCount —
        // they ARE the brand. Always null.
        brand: null,
        viewCount: null,
        sortOrder: 1000 + idx,
      };
    }),
  );

  // Live example videos — snapshot the CURRENT top picks into the brief.
  //
  // Thumbnails ride in as LIVE_EXAMPLE brief assets whose `signedUrl` is the
  // platform CDN URL (the worker's downloadTo fetches any https URL); the
  // skill copies the downloaded file into `public/assets/` like every other
  // asset, so the deployed static site serves its OWN copy — platform CDN
  // URLs expire, baked copies don't. `brand`/`viewCount` are populated so
  // the scaffold's deriveBrandBreakdown can roll live work into the
  // per-brand result rows alongside manual viral assets.
  //
  // Gated on the portfolio's saved selection (enabled + publicId) AND a
  // non-empty pick: a manual portfolio emits NEITHER the key nor any
  // LIVE_EXAMPLE asset, keeping its brief JSON byte-identical.
  const livePicks =
    portfolio.liveExamplesEnabled && portfolio.publicId
      ? params.liveExamples ?? []
      : [];
  const liveAssets: BriefAsset[] = livePicks.map((pick, idx) => ({
    id: `live-${pick.postId}`,
    kind: "LIVE_EXAMPLE" as const,
    localFile: `live_example-${pick.postId}.jpg`,
    signedUrl: pick.thumbnailUrl,
    mimeType: "image/jpeg",
    caption: pick.caption,
    brand: pick.brand,
    viewCount: pick.viewsDisplay,
    sortOrder: 2000 + idx,
  }));
  const liveExamplesBrief: LiveExamplesBrief | undefined =
    livePicks.length > 0 && portfolio.publicId
      ? {
          endpoint: buildLiveExamplesUrl(portfolio.publicId),
          items: livePicks.map((pick) => ({
            id: pick.postId,
            platform: pick.platform,
            brand: pick.brand,
            viewCount: pick.viewsDisplay,
            caption: pick.caption,
            localFile: `live_example-${pick.postId}.jpg`,
          })),
        }
      : undefined;

  // ── Video categories (showcase grouping) ────────────────────────────────
  //
  // Collect ONLY non-default (non-NORMAL) categories, keyed by tile id:
  //   - manual showcase assets → BriefAsset.id (from PortfolioAsset.category)
  //   - live picks            → the post id (from form.liveExamples.categories)
  //
  // The whole `videoCategories` key is OMITTED when nothing is categorized, so
  // an un-categorized portfolio's brief stays byte-identical (and the worker's
  // brief hash unchanged). A stale/unknown category string defaults to NORMAL
  // (dropped) — never a way to inject an unknown grouping into the scaffold.
  const isShowcaseCategory = (
    value: string | null | undefined,
  ): value is Exclude<PortfolioVideoCategory, "NORMAL"> =>
    value === "ENGAGEMENT" || value === "EXAMPLE" || value === "WARMUP";

  const videoCategories: Record<string, PortfolioVideoCategory> = {};
  for (const asset of assets) {
    if (
      (asset.kind === "VIRAL_SCREENSHOT" || asset.kind === "EXAMPLE_VIDEO") &&
      isShowcaseCategory(asset.category)
    ) {
      videoCategories[asset.id] = asset.category;
    }
  }
  const liveCategoryMap = form.liveExamples?.categories ?? {};
  for (const pick of livePicks) {
    const cat = liveCategoryMap[pick.postId];
    if (isShowcaseCategory(cat)) videoCategories[pick.postId] = cat;
  }
  const hasVideoCategories = Object.keys(videoCategories).length > 0;

  // Derive paid-ness from the persistent `paidAt`, NOT the transient status:
  // the worker flips status to GENERATING before this runs, so a PAID
  // portfolio being regenerated would otherwise read as unpaid and bake the
  // "keep this site live / upgrade" trial banner into the deployed paid site.
  const isPaid = portfolio.status === "PAID" || portfolio.paidAt != null;

  return {
    schemaVersion: 1,
    portfolioId: portfolio.id,
    slug: portfolio.slug,
    briefVersion: portfolio.briefVersion,
    feedback: feedback ?? null,
    form,
    assets: [...briefAssets, ...adminBrandAssets, ...liveAssets],
    // Conditional spread — a manual portfolio's brief must not carry the key
    // at all (JSON.stringify byte-identity → stable brief hash → cache hits
    // → byte-identical rebuilds for existing portfolios).
    ...(liveExamplesBrief ? { liveExamples: liveExamplesBrief } : {}),
    // Same byte-identity discipline: present ONLY when ≥1 video is categorized.
    ...(hasVideoCategories ? { videoCategories } : {}),
    trial: {
      trialEndsAt: portfolio.trialEndsAt?.toISOString() ?? null,
      isPaid,
      // Populate the upgrade URL whenever the portfolio is NOT paid — the
      // banner's job is "let the creator pay if they haven't yet."
      //
      // The previous LIVE_TRIAL/TAKEN_DOWN allowlist was too narrow: the
      // brief is ALWAYS built while the worker is generating the site, so
      // `portfolio.status` is `GENERATING` at this exact moment for every
      // regeneration. That made `upgradeUrl` permanently null on every
      // regen output, and the deployed scaffold fell back to the marketing
      // link — creators could not pay from their own banner.
      //
      // Semantic gate (`!isPaid`) reflects intent directly and naturally
      // covers every non-paid status (LIVE_TRIAL, TAKEN_DOWN, GENERATING,
      // PENDING, GENERATION_FAILED, DELETED). The downstream relay
      // (`app/portfolio/[id]/keep/page.tsx`) and API
      // (`app/api/portfolio/[id]/keep/route.ts`) defensively re-check the
      // status and either short-circuit (DELETED → 404, PAID → already-
      // paid screen) or return a friendly 409 ("not ready yet") — so an
      // emitted URL that lands on a non-payable status fails closed with
      // user-friendly copy instead of dead-ending the banner.
      upgradeUrl: isPaid ? null : buildKeepLiveUrl(portfolio.id),
    },
  };
}
