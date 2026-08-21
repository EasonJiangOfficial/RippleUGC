/**
 * /api/editor/posts/[id]/deliveries — the EDITOR's outbound files for one post.
 *
 * `ScheduledPost.editedVideoId` holds exactly ONE `Video`, and the next round
 * overwrites it. This is where files 2..n of a round live, and where round 1
 * stays reachable after round 2 lands: one `PostEditDelivery` row per delivered
 * file, stamped with `revisionNumber`.
 *
 * ── A DELIVERY IS A VIDEO ID, NOT AN UPLOAD ───────────────────────────────
 * The editor already uploaded the file through the normal video uploader (the
 * same path `deliverEdit` uses for the primary cut). So POST takes video ids,
 * copies the storage columns off those rows, and mints no presigned PUT of its
 * own. A second upload path would be a second allowlist, a second byte cap and
 * a second multipart planner to keep in step with the first.
 *
 * ── SCOPING, and the PR #777 lesson ───────────────────────────────────────
 * The fence is `requireEditor().creatorUserIds` — the per-seat double-scoped
 * set of creators actually assigned to THIS editor. "Is an editor" is not "is
 * THIS creator's editor". A post outside that set is 403; a post that does not
 * exist is 404, checked in that order.
 *
 * The Video must ALSO be one this editor owns, exactly as the FINISH path
 * checks it. Without that an editor could point a creator's post at any video
 * id they could guess and the creator would be shown a stranger's file as
 * "your editor's delivery".
 *
 * ── uploadedAt: THE PHANTOM-FILE COLUMN ───────────────────────────────────
 * `/api/videos/presign` creates its `Video` row BEFORE the bytes are PUT, so a
 * video id can name an object that never arrived. Every row written here is
 * stamped from a real `headObject`: present -> `uploadedAt` set, absent ->
 * left NULL. The creator's listing filters NULL out
 * (`confirmedDeliveriesQuery`); this editor-facing listing deliberately does
 * NOT, because the person who uploaded a file is the person who should see
 * that it did not finish.
 *
 * ⛔ NOT A PUBLISH GATE. Nothing here touches `videoId`, `editedVideoId`,
 * `creativePhase`, `editorState`, or `lib/posts/editor-hold.ts`. Delivering a
 * file neither holds nor releases a post.
 *
 * MONEY-FREE and METRIC-FREE: filenames, types, sizes, rounds and links.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireEditor } from "@/lib/editor/auth";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";
import { withJsonErrorBoundary, parseJsonBody } from "@/lib/api/json-boundary";
import { headObject } from "@/lib/storage";
import {
  MAX_DELIVERIES_PER_ROUND,
  admitDeliveryBatch,
  clampDeliverySizeBytes,
  deliveryKindFromVideoMime,
} from "@/lib/editing/edit-deliveries";

type Params = { params: Promise<{ id: string }> };

const attachSchema = z.object({
  videoIds: z.array(z.string().min(1)).min(1).max(MAX_DELIVERIES_PER_ROUND),
});

/** What the editor's own tray renders. No storage key: that is server business. */
const DELIVERY_SELECT = {
  id: true,
  revisionNumber: true,
  videoId: true,
  kind: true,
  filename: true,
  contentType: true,
  sizeBytes: true,
  sortOrder: true,
  uploadedAt: true,
} as const;

export interface EditorDeliveryView {
  id: string;
  revisionNumber: number;
  videoId: string | null;
  kind: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  sortOrder: number;
  /** ISO, or null when the object never arrived in storage. */
  uploadedAt: string | null;
}

function toView(row: {
  id: string;
  revisionNumber: number;
  videoId: string | null;
  kind: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  sortOrder: number;
  uploadedAt: Date | null;
}): EditorDeliveryView {
  return { ...row, uploadedAt: row.uploadedAt?.toISOString() ?? null };
}

/**
 * The post, IF this editor is assigned to its creator. Returns the refusal
 * response instead of the post when they are not, so every verb below fences
 * identically and in the same order.
 */
async function assignedPost(id: string, creatorUserIds: readonly string[]) {
  const post = await prisma.scheduledPost.findUnique({
    where: { id },
    select: { id: true, userId: true },
  });
  if (!post) {
    return { post: null, refusal: NextResponse.json({ error: "Not found" }, { status: 404 }) };
  }
  // ⚠️ The assignment set, not a role flag. See the docblock.
  if (!creatorUserIds.includes(post.userId)) {
    return { post: null, refusal: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
  }
  return { post, refusal: null };
}

// ───────────────────────────────────────────────────────────────────────────
// GET — every file this post has had delivered, newest round first.
// ───────────────────────────────────────────────────────────────────────────

async function getHandler(_req: NextRequest, { params }: Params) {
  const { creatorUserIds, error } = await requireEditor();
  if (error) return error;
  const { id } = await params;

  const { refusal } = await assignedPost(id, creatorUserIds);
  if (refusal) return refusal;

  const rows = await prisma.postEditDelivery.findMany({
    where: { scheduledPostId: id },
    select: DELIVERY_SELECT,
    orderBy: [
      { revisionNumber: "desc" },
      { sortOrder: "asc" },
      { createdAt: "asc" },
    ],
  });

  return NextResponse.json({ deliveries: rows.map(toView) });
}

// ───────────────────────────────────────────────────────────────────────────
// POST — attach one or more of the editor's own Videos to THIS round.
// ───────────────────────────────────────────────────────────────────────────

async function postHandler(req: NextRequest, { params }: Params) {
  const { userId, creatorUserIds, error } = await requireEditor();
  if (error) return error;
  const { id } = await params;

  const rl = await checkRateLimit(`edit-deliveries:${userId}`, {
    maxRequests: 60,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many deliveries at once. Give it a moment and try again." },
      { status: 429 },
    );
  }

  const parsed = attachSchema.safeParse(await parseJsonBody(req));
  if (!parsed.success) {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }
  // The client's order IS the display order, so duplicates are dropped without
  // reshuffling what is left.
  const videoIds = [...new Set(parsed.data.videoIds)];

  const { refusal } = await assignedPost(id, creatorUserIds);
  if (refusal) return refusal;

  // Ownership, not just existence — the FINISH path's rule, applied per file.
  const videos = await prisma.video.findMany({
    where: { id: { in: videoIds }, userId: userId! },
    select: {
      id: true,
      filename: true,
      mimeType: true,
      sizeBytes: true,
      storagePath: true,
    },
  });
  if (videos.length !== videoIds.length) {
    // Missing and not-yours are ONE refusal on purpose: an editor must not be
    // able to probe for other people's video ids.
    return NextResponse.json(
      { error: "One of those videos is not available." },
      { status: 404 },
    );
  }
  const byId = new Map(videos.map((v) => [v.id, v]));

  // Storage is asked BEFORE the transaction: a HEAD request inside it would
  // hold the post's row lock across a network round trip.
  // `headObject` returns null ONLY on a real 404 and throws on anything else,
  // and the throw is left alone on purpose: swallowing a transient S3 error
  // into "not uploaded" would file the row NULL, hide it from the creator, and
  // tell the editor it went fine. A 500 they can retry is the honest answer.
  const heads = new Map(
    await Promise.all(
      videos.map(async (v) => [v.id, await headObject(v.storagePath)] as const),
    ),
  );

  const outcome = await prisma.$transaction(async (tx) => {
    // The SAME row lock every terminal editing path takes, so two concurrent
    // attaches cannot both read the pre-write count and both pass the cap, and
    // the round cannot change under us mid-write.
    await tx.$queryRaw`SELECT "id" FROM "ScheduledPost" WHERE "id" = ${id} FOR UPDATE`;
    const locked = await tx.scheduledPost.findUnique({
      where: { id },
      select: { editRevisionCount: true },
    });
    if (!locked) return { status: 404 as const, message: "Not found" };

    // THE ROUND, read under the lock. A concurrent REQUEST_REVISION that
    // incremented the counter must not file this delivery under the old round.
    const revisionNumber = locked.editRevisionCount;

    const existing = await tx.postEditDelivery.findMany({
      where: { scheduledPostId: id, revisionNumber },
      select: { videoId: true, sortOrder: true },
    });
    const already = new Set(
      existing.map((r) => r.videoId).filter((v): v is string => v !== null),
    );
    const fresh = videoIds.filter((v) => !already.has(v));

    // Re-attaching a file already on this round is an idempotent success, not
    // a duplicate row: a double-click on Deliver must not double the tray.
    if (fresh.length === 0) return { status: 200 as const, revisionNumber };

    const admission = admitDeliveryBatch({
      existingCount: existing.length,
      requestedCount: fresh.length,
    });
    if (!admission.ok) {
      return { status: admission.status, message: admission.message };
    }

    let sortOrder = existing.reduce((max, r) => Math.max(max, r.sortOrder), -1);
    await tx.postEditDelivery.createMany({
      data: fresh.map((videoId) => {
        const video = byId.get(videoId)!;
        const head = heads.get(videoId) ?? null;
        return {
          scheduledPostId: id,
          revisionNumber,
          deliveredByUserId: userId!,
          videoId,
          kind: deliveryKindFromVideoMime(video.mimeType),
          storagePath: video.storagePath,
          filename: video.filename,
          contentType: video.mimeType,
          sizeBytes: clampDeliverySizeBytes(
            head?.contentLength ?? video.sizeBytes,
          ),
          sortOrder: ++sortOrder,
          // NULL when storage has no such object: the row is kept, shown to
          // the editor as "did not finish", and never offered to the creator.
          uploadedAt: head ? new Date() : null,
        };
      }),
    });

    return { status: 200 as const, revisionNumber };
  });

  if (outcome.status !== 200) {
    return NextResponse.json(
      { error: outcome.message },
      { status: outcome.status },
    );
  }

  const rows = await prisma.postEditDelivery.findMany({
    where: { scheduledPostId: id },
    select: DELIVERY_SELECT,
    orderBy: [
      { revisionNumber: "desc" },
      { sortOrder: "asc" },
      { createdAt: "asc" },
    ],
  });
  return NextResponse.json({ deliveries: rows.map(toView) });
}

// ───────────────────────────────────────────────────────────────────────────
// DELETE — take one file back off the delivery, before or after Finish.
// ───────────────────────────────────────────────────────────────────────────

async function deleteHandler(req: NextRequest, { params }: Params) {
  const { creatorUserIds, error } = await requireEditor();
  if (error) return error;
  const { id } = await params;

  const deliveryId = new URL(req.url).searchParams.get("deliveryId");
  if (!deliveryId) {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }

  const { refusal } = await assignedPost(id, creatorUserIds);
  if (refusal) return refusal;

  // The ROW only. The storage object belongs to the editor's `Video` row,
  // which still points at it — deleting it here would break their own library.
  // Already gone is a success: a double-click on Remove is not an error.
  await prisma.postEditDelivery.deleteMany({
    where: { id: deliveryId, scheduledPostId: id },
  });
  return NextResponse.json({ ok: true });
}

export const GET = withJsonErrorBoundary(
  "editor/posts/[id]/deliveries GET",
  getHandler,
);
export const POST = withJsonErrorBoundary(
  "editor/posts/[id]/deliveries POST",
  postHandler,
);
export const DELETE = withJsonErrorBoundary(
  "editor/posts/[id]/deliveries DELETE",
  deleteHandler,
);
