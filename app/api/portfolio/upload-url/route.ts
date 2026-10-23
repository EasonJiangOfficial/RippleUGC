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
import { portfolioAssetKey } from "@/lib/portfolio/asset-paths";
import { z } from "zod";
import { createId } from "@paralleldrive/cuid2";
import { createSignedUploadUrl } from "@/lib/storage";
import { getClientIp } from "@/lib/rate-limit";
import { limitUploadUrl } from "@/lib/portfolio/rate-limit";

const IMAGE_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);
/**
 * Video mimes allowed for the "best work" showcase clips. Self-hosted files
 * only — played via a native <video> in the static site, never social embeds.
 * MOV (quicktime) is included because iPhone screen-recordings export as MOV.
 */
const VIDEO_MIME = new Set([
  "video/mp4",
  "video/quicktime",
  "video/webm",
]);
const IMAGE_MAX_SIZE = 25 * 1024 * 1024; // 25 MB
/**
 * Video cap — higher than images because clips are heavier, but deliberately
 * modest so the portfolio's static bundle stays fast-loading and cheap to
 * serve, and the worker's per-job download/bundle stays bounded. 100 MB is
 * ~90-120s of well-compressed 1080p; raw multi-hundred-MB clips would make the
 * generated site slow AND costly on bandwidth, so creators are nudged to
 * upload short, compressed clips. Kept in sync with EXAMPLE_VIDEO_MAX_BYTES.
 */
const VIDEO_MAX_SIZE = 100 * 1024 * 1024; // 100 MB

const schema = z.object({
  filename: z.string().min(1).max(255),
  contentType: z.string().min(1).max(128),
  sizeBytes: z.number().int().positive(),
});

function extFor(mime: string): string {
  if (mime.includes("png")) return "png";
  if (mime.includes("webp")) return "webp";
  if (mime.includes("gif")) return "gif";
  if (mime.includes("mp4")) return "mp4";
  if (mime.includes("quicktime")) return "mov";
  if (mime.includes("webm")) return "webm";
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

  const isImage = IMAGE_MIME.has(contentType);
  const isVideo = VIDEO_MIME.has(contentType);
  if (!isImage && !isVideo) {
    return NextResponse.json(
      {
        error:
          "Only JPEG, PNG, WebP, GIF images or MP4, MOV, WebM videos are allowed",
      },
      { status: 415 },
    );
  }
  const maxSize = isVideo ? VIDEO_MAX_SIZE : IMAGE_MAX_SIZE;
  if (sizeBytes > maxSize) {
    return NextResponse.json(
      {
        error: isVideo
          ? "Video exceeds the 100 MB limit"
          : "Image exceeds the 25 MB limit",
      },
      { status: 413 },
    );
  }

  // Path prefix is non-guessable; submit re-validates the prefix.
  const assetId = createId();
  // Built by the SAME module that validates it on the way back in — see
  // lib/portfolio/asset-paths.ts. Hand-rolling the template here is how the
  // minted shape and the accepted shape drift apart.
  const storagePath = portfolioAssetKey(assetId, extFor(contentType));

  try {
    // Task #131: bind the validated `sizeBytes` into the signature so the cap
    // enforced above (25 MB image / 100 MB video) is not merely advisory — a
    // client that got a URL for a 1-byte upload could otherwise still PUT up
    // to any size and have S3 accept and bill it.
    const uploadUrl = await createSignedUploadUrl(storagePath, contentType, sizeBytes);
    return NextResponse.json({ storagePath, uploadUrl });
  } catch (err) {
    console.error("[portfolio/upload-url] failed:", err);
    return NextResponse.json(
      { error: "Could not create an upload URL. Please try again." },
      { status: 500 },
    );
  }
}
