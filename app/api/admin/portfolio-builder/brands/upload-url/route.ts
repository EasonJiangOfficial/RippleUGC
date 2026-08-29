/**
 * POST /api/admin/portfolio-builder/brands/upload-url
 *
 * Returns a presigned S3 PUT URL so the admin can upload a brand logo from the
 * dashboard. The returned `storagePath` is then passed to the brand-create
 * endpoint as `logoPath`.
 *
 * Admin-only. Validates MIME + size.
 */
import { NextRequest, NextResponse } from "next/server";
import { portfolioBrandLogoKey } from "@/lib/portfolio/asset-paths";
import { z } from "zod";
import { createId } from "@paralleldrive/cuid2";
import { createSignedUploadUrl } from "@/lib/storage";
import { requireAdmin } from "@/lib/admin-auth";

const ALLOWED_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/svg+xml",
]);
const MAX_SIZE = 5 * 1024 * 1024; // 5 MB — logos are small

const schema = z.object({
  contentType: z.string().min(1).max(128),
  sizeBytes: z.number().int().positive(),
});

function extFor(mime: string): string {
  if (mime.includes("png")) return "png";
  if (mime.includes("webp")) return "webp";
  if (mime.includes("svg")) return "svg";
  return "jpg";
}

export async function POST(req: NextRequest) {
  const { error } = await requireAdmin("page:portfolio-builder");
  if (error) return error;

  const body = await req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.errors[0]?.message ?? "Invalid request" },
      { status: 400 },
    );
  }
  const { contentType, sizeBytes } = parsed.data;

  if (!ALLOWED_MIME.has(contentType)) {
    return NextResponse.json(
      { error: "Only JPEG, PNG, WebP or SVG images are allowed" },
      { status: 415 },
    );
  }
  if (sizeBytes > MAX_SIZE) {
    return NextResponse.json(
      { error: "Logo exceeds the 5 MB limit" },
      { status: 413 },
    );
  }

  // Same module that validates it on the way back in — see the note in
  // app/api/portfolio/upload-url/route.ts.
  const storagePath = portfolioBrandLogoKey(createId(), extFor(contentType));

  try {
    // Task #131: bind the validated `sizeBytes` into the signature — the 5 MB
    // cap above previously constrained only a client that chose to honor it.
    const uploadUrl = await createSignedUploadUrl(storagePath, contentType, sizeBytes);
    return NextResponse.json({ storagePath, uploadUrl });
  } catch (err) {
    console.error("[portfolio-builder/brands/upload-url] failed:", err);
    return NextResponse.json(
      { error: "Could not create an upload URL. Please try again." },
      { status: 500 },
    );
  }
}
