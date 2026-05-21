/**
 * POST /api/portfolio/upload-url
 *
 * Public, no-auth. Returns a presigned S3 PUT URL so the browser can upload a
 * portfolio asset (photo / screenshot / logo) directly to S3 under the
 * `portfolio-assets/` prefix.
 *
 * The returned `storagePath` is what the client later references in the
 * submit payload. Rate-limited per IP; validates MIME + size.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createId } from "@paralleldrive/cuid2";
import { createSignedUploadUrl } from "@/lib/storage";
import { getClientIp } from "@/lib/rate-limit";
import { limitUploadUrl } from "@/lib/portfolio/rate-limit";

const ALLOWED_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);
const MAX_SIZE = 25 * 1024 * 1024; // 25 MB

const schema = z.object({
  filename: z.string().min(1).max(255),
  contentType: z.string().min(1).max(128),
  sizeBytes: z.number().int().positive(),
});

function extFor(mime: string): string {
  if (mime.includes("png")) return "png";
  if (mime.includes("webp")) return "webp";
  if (mime.includes("gif")) return "gif";
  return "jpg";
}

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);
  const rl = await limitUploadUrl(ip);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many upload requests. Please slow down." },
      { status: 429 },
    );
  }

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
      { error: "Only JPEG, PNG, WebP or GIF images are allowed" },
      { status: 415 },
    );
  }
  if (sizeBytes > MAX_SIZE) {
    return NextResponse.json(
      { error: "Image exceeds the 25 MB limit" },
      { status: 413 },
    );
  }

  // Path prefix is non-guessable; submit re-validates the prefix.
  const assetId = createId();
  const storagePath = `portfolio-assets/${assetId}.${extFor(contentType)}`;

  try {
    const uploadUrl = await createSignedUploadUrl(storagePath, contentType);
    return NextResponse.json({ storagePath, uploadUrl });
  } catch (err) {
    console.error("[portfolio/upload-url] failed:", err);
    return NextResponse.json(
      { error: "Could not create an upload URL. Please try again." },
      { status: 500 },
    );
  }
}
