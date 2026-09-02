/**
 * POST /api/portfolio/connected/brand-logo   { brandUserId }
 *
 * Session-authed. Copies a detected brand's logo into the portfolio-assets
 * S3 prefix and returns a regular `AssetRef` — shape-identical to a
 * creator-uploaded custom logo, so the rest of the pipeline (submit
 * validation, brief build, worker download, static bake) needs ZERO new
 * code paths and the deployed site serves its OWN public copy instead of
 * leaking any private Ripple endpoint.
 *
 * Authorization: the creator must actually work with the brand
 * (`detectCreatorBrands` re-runs the relationship check) — an arbitrary
 * brandUserId can never be used to lift another brand's logo.
 */
import { NextRequest, NextResponse } from "next/server";
import { portfolioAssetKey } from "@/lib/portfolio/asset-paths";
import { z } from "zod";
import { createId } from "@paralleldrive/cuid2";
import { requireSession } from "@/lib/session";
import { detectCreatorBrands } from "@/lib/portfolio/detected-brands";
import { downloadFile, uploadBuffer } from "@/lib/storage";

const bodySchema = z.object({
  brandUserId: z.string().min(1).max(64),
});

/** Brand logos upload as JPEG/PNG/WebP (see /api/brand/logo). */
function mimeForLogoPath(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  return "image/jpeg";
}

function extForMime(mime: string): string {
  if (mime === "image/png") return "png";
  if (mime === "image/webp") return "webp";
  return "jpg";
}

export async function POST(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const body = await req.json().catch(() => null);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  try {
    const brands = await detectCreatorBrands(userId!);
    const brand = brands.find(
      (b) => b.brandUserId === parsed.data.brandUserId,
    );
    if (!brand) {
      // Generic 404 — don't reveal whether the brand exists at all.
      return NextResponse.json(
        { error: "Brand not found" },
        { status: 404 },
      );
    }
    if (!brand.brandLogo) {
      return NextResponse.json(
        { error: "This brand has no logo on file. Upload one instead." },
        { status: 404 },
      );
    }

    const blob = await downloadFile(brand.brandLogo);
    const buffer = Buffer.from(await blob.arrayBuffer());
    const mimeType = mimeForLogoPath(brand.brandLogo);
    // Shared builder, so this third mint site cannot drift from the shape
    // `isPortfolioAssetPath` accepts. See lib/portfolio/asset-paths.ts.
    const storagePath = portfolioAssetKey(createId(), extForMime(mimeType));
    await uploadBuffer(storagePath, buffer, mimeType);

    return NextResponse.json({
      assetRef: {
        storagePath,
        mimeType,
        sizeBytes: buffer.byteLength,
      },
      name: brand.name,
    });
  } catch (err) {
    console.error("[portfolio/connected/brand-logo] failed:", err);
    return NextResponse.json(
      { error: "Could not copy the brand logo. Try uploading it instead." },
      { status: 500 },
    );
  }
}
