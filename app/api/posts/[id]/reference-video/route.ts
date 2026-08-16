/**
 * PATCH /api/posts/[id]/reference-video
 *
 * Attach or detach the planner's reference-video link on a scheduled
 * post. Independent of the post's status / pipeline-stage updates —
 * those live on PATCH /api/posts/[id] and (separately) on the status
 * endpoint, so the two flows don't fight over the same request body.
 *
 * Body shape:
 *   * Attach:  { type: "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO",
 *                referenceVideoId: string }
 *   * Detach:  { type: null, referenceVideoId: null }  (both must be null)
 *
 * Errors:
 *   * 400 — invalid body
 *   * 401 — unauthorised
 *   * 403 — not a Pro user (inspiration content is Pro-gated)
 *   * 404 — post not found (or not owned), or reference video missing
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { ReferenceVideoType } from "@prisma/client";
import { requireSoftwareFeatureUser } from "@/lib/plan";
import {
  linkReferenceVideo,
  unlinkReferenceVideo,
  PostNotFoundError,
  ReferenceVideoNotFoundError,
} from "@/lib/posts/reference-video";

// Two valid request shapes — `.strict()` rejects any unknown keys so
// callers can't half-link / half-unlink by mixing payload fields.
const patchSchema = z.union([
  z
    .object({
      type: z.enum(["TREND_VIDEO", "PUBLIC_CREATOR_VIDEO"]),
      referenceVideoId: z.string().trim().min(1).max(64),
    })
    .strict(),
  z
    .object({
      type: z.null(),
      referenceVideoId: z.null(),
    })
    .strict(),
]);

type Params = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, { params }: Params) {
  // Pro-gated: linking reads from TrendVideo / PublicCreatorVideo and
  // returns a snapshot, which is the same inspiration content gated on
  // GET /api/inspiration/videos. A 401-only check would let a Free
  // user link & receive the snapshot they cannot otherwise discover.
  const { userId, error } = await requireSoftwareFeatureUser();
  if (error) return error;

  const { id } = await params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid request" },
      { status: 400 },
    );
  }

  try {
    if (parsed.data.type === null) {
      const updated = await unlinkReferenceVideo(id, userId!);
      return NextResponse.json({
        id: updated.id,
        referenceVideoType: null,
        referenceVideoId: null,
        referenceVideoSnapshot: null,
      });
    }

    const updated = await linkReferenceVideo(
      id,
      ReferenceVideoType[parsed.data.type],
      parsed.data.referenceVideoId,
      userId!,
    );
    return NextResponse.json({
      id: updated.id,
      referenceVideoType: updated.referenceVideoType,
      referenceVideoId: updated.referenceVideoId,
      referenceVideoSnapshot: updated.referenceVideoSnapshot,
      // The (possibly newly auto-filled) shooting script, so the planner's
      // Script field updates immediately when the transcript is attached.
      script: updated.script,
      // The (possibly newly auto-filled) caption — the reference video's caption
      // with hashtags stripped — so the planner's caption updates immediately.
      description: updated.description,
    });
  } catch (err) {
    if (err instanceof PostNotFoundError) {
      return NextResponse.json({ error: "Post not found" }, { status: 404 });
    }
    if (err instanceof ReferenceVideoNotFoundError) {
      return NextResponse.json(
        { error: "Reference video not found" },
        { status: 404 },
      );
    }
    console.error("[posts/reference-video] Failed:", err);
    return NextResponse.json(
      { error: "Failed to update reference video." },
      { status: 500 },
    );
  }
}
