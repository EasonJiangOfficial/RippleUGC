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
} from "@/lib/portfolio/schema";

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

export interface BriefAsset {
  id: string;
  kind: PortfolioAsset["kind"];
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

export interface PortfolioBrief {
  schemaVersion: 1;
  portfolioId: string;
  slug: string;
  briefVersion: number;
  /** Set only for REGENERATION runs — the skill applies *only* this feedback. */
  feedback: string | null;
  form: PortfolioFormValues;
  assets: BriefAsset[];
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
    assets: [...briefAssets, ...adminBrandAssets],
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
