/**
 * POST /api/posts/[id]/reference-video/from-url
 *
 * Attach a reference video to a scheduled post from a pasted TikTok /
 * Instagram / YouTube link. Sibling of PATCH /api/posts/[id]/reference-video
 * (which links an already-known library row) — this one resolves the URL
 * into a library row first, scraping it inline when it's not already held.
 *
 * Body: { url: string }
 *
 * Flow:
 *   1. parseVideoUrl + library check (reuse) / inline scrape + find-or-create
 *      PublicCreatorVideo — see lib/posts/reference-from-url.
 *   2. Attach via the SAME linkReferenceVideo helper the PATCH route uses, so
 *      the snapshot shape is byte-identical across both flows.
 *   3. Return { referenceVideoType, referenceVideoId, referenceVideoSnapshot }
 *      so the UI can render the attached reference immediately.
 *
 * Errors:
 *   * 400 — invalid body / unparseable URL.
 *   * 401 — unauthorised.
 *   * 403 — not a Pro user (reference videos are Pro-gated, same as PATCH).
 *   * 404 — post not found (or not owned).
 *   * 422 — the URL was valid but scraping it failed.
 *   * 429 — per-user rate limit exceeded (this route runs an inline
 *           RapidAPI/yt-dlp scrape that can take up to ~60s).
 *   * 500 — unexpected error.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSoftwareFeatureUser } from "@/lib/plan";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  linkReferenceVideo,
  PostNotFoundError,
  ReferenceVideoNotFoundError,
} from "@/lib/posts/reference-video";
import {
  resolvePublicCreatorVideoFromUrl,
  InvalidReferenceUrlError,
  ReferenceScrapeError,
} from "@/lib/posts/reference-from-url";

const bodySchema = z
  .object({
    url: z.string().trim().min(1).max(2048),
  })
  .strict();

type Params = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Params) {
  // Pro-gated: same gate as the PATCH reference-video route. Linking returns
  // an inspiration snapshot that Free users can't otherwise discover.
  const { userId, error } = await requireSoftwareFeatureUser();
  if (error) return error;

  // Per-user rate limit (codex MEDIUM-4). Unlike the PATCH route (which links
  // an already-known library row), this endpoint runs an inline RapidAPI /
  // yt-dlp scrape that can take up to ~60s — a tight loop would pin a worker
  // slot and burn scrape-API quota. 10/min/user is generous for genuine use.
  // Same mechanism as /api/inspiration/ask. Trials are unlimited to create so
  // the gate is keyed on the user, not the plan.
  const rl = await checkRateLimit(`reference-from-url:${userId}`, {
    maxRequests: 10,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      {
        error:
          "You're attaching reference videos too quickly. Please try again in a minute.",
      },
      { status: 429 },
    );
  }

  const { id } = await params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid request" },
      { status: 400 },
    );
  }

  try {
    // Resolve (reuse-or-scrape) the library row for the pasted URL.
    const resolved = await resolvePublicCreatorVideoFromUrl(parsed.data.url);

    // Attach via the shared helper so the snapshot/attach logic is identical
    // to the PATCH route's.
    const updated = await linkReferenceVideo(
      id,
      resolved.type,
      resolved.referenceVideoId,
      userId!,
    );

    return NextResponse.json({
      id: updated.id,
      referenceVideoType: updated.referenceVideoType,
      referenceVideoId: updated.referenceVideoId,
      referenceVideoSnapshot: updated.referenceVideoSnapshot,
      // Auto-filled from the reference on attach (same as the PATCH route): the
      // shooting script from the transcript, and the caption (`description`)
      // from the reference's caption with hashtags stripped.
      script: updated.script,
      description: updated.description,
    });
  } catch (err) {
    if (err instanceof InvalidReferenceUrlError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    if (err instanceof ReferenceScrapeError) {
      return NextResponse.json({ error: err.message }, { status: 422 });
    }
    if (err instanceof PostNotFoundError) {
      return NextResponse.json({ error: "Post not found" }, { status: 404 });
    }
    if (err instanceof ReferenceVideoNotFoundError) {
      // The row we just resolved/created vanished between resolve and attach
      // (ingestion churn / race). Surface as a 404 like the PATCH route.
      return NextResponse.json(
        { error: "Reference video not found" },
        { status: 404 },
      );
    }
    console.error("[posts/reference-video/from-url] Failed:", err);
    return NextResponse.json(
      { error: "Failed to attach reference video." },
      { status: 500 },
    );
  }
}
