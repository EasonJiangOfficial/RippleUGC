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

export interface BriefAsset {
  id: string;
  kind: PortfolioAsset["kind"];
  /** Local filename the worker writes the download to (inside `assets/`). */
  localFile: string;
  signedUrl: string;
  mimeType: string;
  caption: string | null;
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
  };
}

function fileExtFor(mimeType: string): string {
  if (mimeType.includes("png")) return "png";
  if (mimeType.includes("webp")) return "webp";
  if (mimeType.includes("gif")) return "gif";
  if (mimeType.includes("svg")) return "svg";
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
        sortOrder: 1000 + idx,
      };
    }),
  );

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
      isPaid: portfolio.status === "PAID",
    },
  };
}
