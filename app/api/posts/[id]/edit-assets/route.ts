/**
 * /api/posts/[id]/edit-assets — THE MULTI-FILE EDITOR HAND-OFF, creator side.
 *
 * Before this route the hand-off attached exactly ONE video
 * (`SendClipsToEditorButton`'s `videoIdToAttach` -> `ScheduledPost.videoId`).
 * Owner, 2026-08-19: *"for editing people are going to upload multiple clips,
 * videos, images, sounds"*. This is the many-files-of-mixed-types path.
 *
 * ── ONE route file, four verbs on POST, deliberately ──────────────────────
 * A file's life is presign -> PUT (straight to S3) -> confirm, and a large one
 * adds multipart complete/abort. Splitting five server steps across five route
 * files buys nothing here — they share one authorization check, one post
 * lookup, and one set of caps — and every extra file is another place for the
 * guard to be forgotten. `op` discriminates.
 *
 * ── AUTHORIZATION ─────────────────────────────────────────────────────────
 * The post must belong to the CALLER. There is no org/editor branch on this
 * route at all: an editor READS these assets through
 * `GET /api/editor/posts/[id]/edit-assets`, which fences on
 * `requireEditor().creatorUserIds`. Two routes, two audiences, neither
 * pretending to serve the other.
 *
 * ── WHY THE CAPS ARE REAL HERE ────────────────────────────────────────────
 * `MAX_EDIT_ASSET_TOTAL_BYTES` existed on the V2 branch and never fired: its
 * only caller passed a hardcoded `existingBytes: 0`. Here `existingCount` and
 * `existingBytes` are AGGREGATED FROM THE DATABASE over every row already on
 * the post, inside a transaction that first takes the post's row lock, so two
 * concurrent presigns cannot both read the pre-write total and both pass.
 *
 * The per-file size is not merely trusted either: the declared `sizeBytes` is
 * BOUND INTO THE PRESIGNED SIGNATURE (`createSignedUploadUrl`'s third argument;
 * per-part lengths for multipart), so S3 refuses a PUT whose real
 * `Content-Length` differs, before a byte is stored. `op: "confirm"` then
 * re-reads the object's real `ContentLength` with `headObject` and writes THAT.
 *
 * ── WHAT THIS ROUTE MUST NEVER TOUCH ──────────────────────────────────────
 * No metric column. Not `viewCount`, not `likeCount`, not `commentCount`, not
 * a zero into any of them. Attaching material to a post says nothing about how
 * that post performed. Nor does it touch `videoId`, `editedVideoId`, the
 * publish hold, or any pay/earnings field.
 *
 * It also deliberately does NOT call `canUploadVideo` / `incrementUploadCount`.
 * Those meter the per-plan DAILY POST cap, and these files are not posts — a
 * creator who attaches eight b-roll clips to one brief has published nothing.
 * The cost guard for this route is the per-post byte ceiling above.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createId } from "@paralleldrive/cuid2";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";
import { routeHandler, parseJsonBody } from "@/lib/api/json-boundary";
import {
  abortMultipartUpload,
  completeMultipartUpload,
  createMultipartUpload,
  createSignedPartUploadUrl,
  createSignedUploadUrl,
  deleteStorageObject,
  headObject,
  isNoSuchUploadError,
  listMultipartParts,
  type CompletedPart,
} from "@/lib/storage";
import { choosePartSize, planParts, shouldUseMultipart } from "@/lib/upload/part-plan";
import { lockAssetPresignPost } from "@/lib/editing/lock-asset-presign-post";
import {
  admitEditAssetUpload,
  editAssetExtension,
  sanitizeEditAssetFilename,
} from "@/lib/editing/edit-assets";

type Params = { params: Promise<{ id: string }> };

const presignSchema = z.object({
  op: z.literal("presign"),
  filename: z.string().min(1),
  contentType: z.string().min(1),
  sizeBytes: z.number().int().positive(),
});

const completeSchema = z.object({
  op: z.literal("complete"),
  assetId: z.string().min(1),
  uploadId: z.string().min(1),
  parts: z
    .array(
      z.object({
        partNumber: z.number().int().positive(),
        etag: z.string().nullable(),
      }),
    )
    .min(1),
});

const abortSchema = z.object({
  op: z.literal("abort"),
  assetId: z.string().min(1),
  uploadId: z.string().min(1),
});

const confirmSchema = z.object({
  op: z.literal("confirm"),
  assetId: z.string().min(1),
});

const bodySchema = z.discriminatedUnion("op", [
  presignSchema,
  completeSchema,
  abortSchema,
  confirmSchema,
]);

/** What every surface renders. No storage key: the key is server business. */
const ASSET_SELECT = {
  id: true,
  kind: true,
  filename: true,
  contentType: true,
  sizeBytes: true,
  sortOrder: true,
  uploadedAt: true,
} as const;

export interface EditAssetView {
  id: string;
  kind: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  sortOrder: number;
  /** ISO, or null while the object has not been confirmed in storage. */
  uploadedAt: string | null;
}

function toView(row: {
  id: string;
  kind: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  sortOrder: number;
  uploadedAt: Date | null;
}): EditAssetView {
  return { ...row, uploadedAt: row.uploadedAt?.toISOString() ?? null };
}

/**
 * The post, IF the caller owns it. `null` for both "no such post" and "not
 * yours" — a creator must not be able to probe for other creators' post ids.
 */
async function ownedPost(postId: string, userId: string) {
  const post = await prisma.scheduledPost.findFirst({
    where: { id: postId, userId },
    select: { id: true },
  });
  return post;
}

/** One asset, IF it hangs off a post the caller owns. */
async function ownedAsset(assetId: string, postId: string, userId: string) {
  return prisma.postEditAsset.findFirst({
    where: { id: assetId, scheduledPostId: postId, post: { userId } },
    select: { id: true, storagePath: true, contentType: true, sizeBytes: true },
  });
}

// ───────────────────────────────────────────────────────────────────────────
// GET — every file on this post's hand-off, in display order.
// ───────────────────────────────────────────────────────────────────────────

async function getHandler(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;
  const { id } = await params;

  if (!(await ownedPost(id, userId!))) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const assets = await prisma.postEditAsset.findMany({
    where: { scheduledPostId: id },
    select: ASSET_SELECT,
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });

  return NextResponse.json({ assets: assets.map(toView) });
}

// ───────────────────────────────────────────────────────────────────────────
// POST — presign / complete / abort / confirm.
// ───────────────────────────────────────────────────────────────────────────

async function postHandler(req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;
  const { id } = await params;

  // A dedicated bucket, sized for the call pattern: each file costs one
  // presign plus one confirm (plus a complete for a large one), and a creator
  // may drop twenty files at once.
  const rl = await checkRateLimit(`edit-assets:${userId}`, {
    maxRequests: 120,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many uploads at once. Give it a moment and try again." },
      { status: 429 },
    );
  }

  const parsed = bodySchema.safeParse(await parseJsonBody(req));
  if (!parsed.success) {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }
  const body = parsed.data;

  if (!(await ownedPost(id, userId!))) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  if (body.op === "presign") return presign(id, userId!, body);
  if (body.op === "complete") return complete(id, userId!, body);
  if (body.op === "abort") return abortUpload(id, userId!, body);
  return confirm(id, userId!, body);
}

/**
 * Admit one more file and mint the URL(s) for it.
 *
 * THE CAP IS ENFORCED HERE, and it is enforced under a lock. The aggregate and
 * the insert run in ONE transaction that first takes `SELECT ... FOR UPDATE` on
 * the post row — the same primitive `lib/editor/locked-post.ts` uses — so N
 * files dropped at once are admitted strictly one at a time and the (N+1)th
 * sees the first N's bytes. Reading the total outside a lock is exactly how a
 * byte ceiling becomes decorative.
 */
async function presign(
  postId: string,
  userId: string,
  body: z.infer<typeof presignSchema>,
) {
  const assetId = createId();

  const decision = await prisma.$transaction(async (tx) => {
    const postState = await lockAssetPresignPost(tx, postId, userId);
    if (postState !== "READY") {
      return { ok: false as const, refusal: postState === "NOT_FOUND"
        ? { message: "Not found", reason: "POST_NOT_FOUND", status: 404 }
        : { message: "This post was cancelled. Refresh before adding clips.", reason: "POST_CANCELLED", status: 409 } };
    }

    const existing = await tx.postEditAsset.aggregate({
      where: { scheduledPostId: postId },
      _count: { _all: true },
      _sum: { sizeBytes: true },
      _max: { sortOrder: true },
    });

    const admission = admitEditAssetUpload({
      contentType: body.contentType,
      sizeBytes: body.sizeBytes,
      existingCount: existing._count._all,
      existingBytes: existing._sum.sizeBytes ?? 0,
    });
    if (!admission.ok) return { ok: false as const, refusal: admission };

    const filename = sanitizeEditAssetFilename(body.filename);
    const ext = editAssetExtension(body.filename, admission.kind);
    // Server-derived key. The client's filename never reaches it.
    const storagePath = `${userId}/edit-assets/${assetId}.${ext}`;

    await tx.postEditAsset.create({
      data: {
        id: assetId,
        scheduledPostId: postId,
        kind: admission.kind,
        storagePath,
        filename,
        contentType: admission.contentType,
        sizeBytes: body.sizeBytes,
        sortOrder: (existing._max.sortOrder ?? -1) + 1,
      },
    });

    return {
      ok: true as const,
      kind: admission.kind,
      contentType: admission.contentType,
      storagePath,
      filename,
    };
  });

  if (!decision.ok) {
    return NextResponse.json(
      { error: decision.refusal.message, reason: decision.refusal.reason },
      { status: decision.refusal.status },
    );
  }

  const { storagePath, contentType, kind, filename } = decision;

  // Small files keep the single presigned PUT; large ones get the same
  // concurrent multipart plan `/api/videos/multipart/create` uses, from the
  // SAME shared planner, so the browser slices exactly the ranges signed here.
  if (!shouldUseMultipart(body.sizeBytes)) {
    const uploadUrl = await createSignedUploadUrl(
      storagePath,
      contentType,
      body.sizeBytes,
    );
    return NextResponse.json({
      assetId,
      kind,
      filename,
      mode: "single" as const,
      uploadUrl,
    });
  }

  const uploadId = await createMultipartUpload(storagePath, contentType);
  const partSize = choosePartSize(body.sizeBytes);
  const plan = planParts(body.sizeBytes, partSize);

  let parts;
  try {
    parts = await Promise.all(
      plan.map(async (p) => ({
        partNumber: p.partNumber,
        start: p.start,
        end: p.end,
        url: await createSignedPartUploadUrl(storagePath, uploadId, p.partNumber, p.length),
      })),
    );
  } catch (err) {
    // Never leave a started multipart upload behind: its parts bill forever.
    try {
      await abortMultipartUpload(storagePath, uploadId);
    } catch {
      /* best-effort; the bucket lifecycle rule is the backstop */
    }
    await prisma.postEditAsset.deleteMany({ where: { id: assetId } });
    throw err;
  }

  return NextResponse.json({
    assetId,
    kind,
    filename,
    mode: "multipart" as const,
    uploadId,
    partSize,
    parts,
  });
}

/** Assemble a multipart upload's parts into the final object. */
async function complete(
  postId: string,
  userId: string,
  body: z.infer<typeof completeSchema>,
) {
  const asset = await ownedAsset(body.assetId, postId, userId);
  if (!asset) return NextResponse.json({ error: "Not found" }, { status: 404 });

  try {
    // The browser can only read an ETag when CORS exposes the header, so a null
    // is expected rather than exceptional: fall back to asking S3 which parts it
    // actually holds. Same rule as /api/videos/multipart/complete.
    const usable: CompletedPart[] | null = body.parts.every(
      (p) => typeof p.etag === "string" && p.etag.trim().length > 0,
    )
      ? body.parts.map((p) => ({ partNumber: p.partNumber, etag: p.etag as string }))
      : null;

    const resolved =
      usable ?? (await listMultipartParts(asset.storagePath, body.uploadId));
    if (resolved.length === 0) {
      return NextResponse.json(
        { error: "That upload did not finish. Try adding the file again." },
        { status: 409 },
      );
    }

    await completeMultipartUpload(asset.storagePath, body.uploadId, resolved);
  } catch (err) {
    // An upload that failed to assemble still holds billable parts.
    try {
      await abortMultipartUpload(asset.storagePath, body.uploadId);
    } catch {
      /* best-effort; the bucket lifecycle rule is the backstop */
    }
    throw err;
  }
  return NextResponse.json({ ok: true });
}

/** Cancel: discard the S3 parts AND the row that pointed at them. */
async function abortUpload(
  postId: string,
  userId: string,
  body: z.infer<typeof abortSchema>,
) {
  const asset = await ownedAsset(body.assetId, postId, userId);
  if (!asset) return NextResponse.json({ ok: true });

  try {
    await abortMultipartUpload(asset.storagePath, body.uploadId);
  } catch (err) {
    // An upload that already completed or was already aborted is a benign
    // double-cancel, not a failure.
    if (!isNoSuchUploadError(err)) throw err;
  }
  await prisma.postEditAsset.deleteMany({ where: { id: asset.id } });
  return NextResponse.json({ ok: true });
}

/**
 * Prove the object is really there, and write ITS size rather than the claim.
 *
 * Defence in depth over the signature binding: the row is only offered to the
 * editor once this has succeeded, so a half-finished drag never shows up in an
 * editor's job as a file that 404s when they click download.
 */
async function confirm(
  postId: string,
  userId: string,
  body: z.infer<typeof confirmSchema>,
) {
  const asset = await ownedAsset(body.assetId, postId, userId);
  if (!asset) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const head = await headObject(asset.storagePath);
  if (!head) {
    return NextResponse.json(
      { error: "That upload did not finish. Try adding the file again." },
      { status: 409 },
    );
  }

  const realSize =
    typeof head.contentLength === "number" && head.contentLength > 0
      ? head.contentLength
      : asset.sizeBytes;

  const updated = await prisma.postEditAsset.update({
    where: { id: asset.id },
    data: { uploadedAt: new Date(), sizeBytes: realSize },
    select: ASSET_SELECT,
  });
  return NextResponse.json({ asset: toView(updated) });
}

// ───────────────────────────────────────────────────────────────────────────
// DELETE — remove one file from the hand-off, object and row.
// ───────────────────────────────────────────────────────────────────────────

async function deleteHandler(req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;
  const { id } = await params;

  const assetId = new URL(req.url).searchParams.get("assetId");
  if (!assetId) {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }

  const asset = await ownedAsset(assetId, id, userId!);
  // Already gone is a success: a double-click on Remove is not an error.
  if (!asset) return NextResponse.json({ ok: true });

  // The ROW goes first. An orphaned object costs storage and is swept by the
  // bucket lifecycle; an orphaned row is a file the editor sees and cannot
  // download, which is the worse failure.
  await prisma.postEditAsset.deleteMany({ where: { id: asset.id } });
  try {
    await deleteStorageObject(asset.storagePath);
  } catch {
    /* best-effort — the row is already gone, so nothing points here */
  }
  return NextResponse.json({ ok: true });
}

export const GET = routeHandler("posts/[id]/edit-assets GET", getHandler);
export const POST = routeHandler("posts/[id]/edit-assets POST", postHandler);
export const DELETE = routeHandler(
  "posts/[id]/edit-assets DELETE",
  deleteHandler,
);
