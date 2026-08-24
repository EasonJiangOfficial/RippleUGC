/**
 * lib/editing/edit-deliveries.ts — THE RULES FOR THE MULTI-FILE DELIVERY, the
 * EDITOR's outbound direction.
 *
 * The mirror of `lib/editing/edit-assets.ts`, and pure for the same reason: no
 * Prisma, no S3, no `next/*`, no React, so the browser and the route handler
 * import the SAME functions.
 *
 * ── THE PROBLEM THIS EXISTS FOR ───────────────────────────────────────────
 * `ScheduledPost.editedVideoId` is exactly ONE `Video`. An editor who finishes
 * a round with a cut, a thumbnail and an alternate version has nowhere to put
 * files 2..n, and the NEXT round overwrites the column, so round 1's cut stops
 * being reachable the moment round 2 lands. `PostEditDelivery` is one row per
 * delivered FILE, stamped with the round it belongs to.
 *
 * ── WHY THERE IS NO SECOND UPLOAD PATH IN HERE ────────────────────────────
 * A delivery is a `Video` the editor already uploaded through the normal video
 * uploader — which is exactly how the single-file delivery on `editedVideoId`
 * works today (`app/api/editor/videos/[id]/route.ts` 403s unless the Video is
 * theirs). So the delivery route takes VIDEO IDS, re-reads the storage columns
 * off those rows, and mints no presigned URL of its own. No allowlist, no
 * per-file byte cap and no multipart planner are restated here: the video
 * uploader already enforced all three before the row existed.
 *
 * ⛔ NOTHING HERE IS A PUBLISH GATE. `lib/posts/editor-hold.ts` remains the
 * single authority on whether a post is held at an editor, and it never reads
 * `PostEditDelivery`. The creator's acceptance is still the one PATCH that
 * repoints `videoId` at `editedVideoId`.
 */
import { editAssetKindFromMime } from "@/lib/editing/edit-assets";

/**
 * Mirrors `PostEditDelivery.kind`. DOCUMENT is in the schema for a caption or
 * project file and is carried here for parity; no writer produces it yet,
 * because every delivery today is a `Video` row (see the module docblock).
 */
export const DELIVERY_KINDS = ["IMAGE", "VIDEO", "AUDIO", "DOCUMENT"] as const;

export type DeliveryKind = (typeof DELIVERY_KINDS)[number];

/**
 * PER-ROUND FILE COUNT. Per ROUND, not per post: deliveries accumulate across
 * revisions on purpose (that is the whole point of `revisionNumber`), so a
 * per-post ceiling would refuse a legitimate fifth revision. The count only
 * stops a scripted client minting unbounded rows; the real cost ceiling is the
 * per-file cap the VIDEO uploader already enforced.
 */
export const MAX_DELIVERIES_PER_ROUND = 20;

/**
 * The label for a delivered file, from the `Video.mimeType` it was stored with.
 *
 * Falls back to VIDEO rather than DOCUMENT: the source row is always one the
 * video uploader created, so an unrecognised container is a video we could not
 * name, not a document.
 */
export function deliveryKindFromVideoMime(
  mimeType: string | null | undefined,
): DeliveryKind {
  return editAssetKindFromMime(mimeType) ?? "VIDEO";
}

export type DeliveryRefusal = {
  ok: false;
  status: 400;
  reason: "TOO_MANY_DELIVERIES";
  message: string;
};

/** Decide whether `requestedCount` more files may join this round. */
export function admitDeliveryBatch(input: {
  /** Files already on THIS round. Server-derived. */
  existingCount: number;
  /** New files, duplicates already removed. Server-derived. */
  requestedCount: number;
}): { ok: true } | DeliveryRefusal {
  if (input.existingCount + input.requestedCount > MAX_DELIVERIES_PER_ROUND) {
    return {
      ok: false,
      status: 400,
      reason: "TOO_MANY_DELIVERIES",
      message: `One round can carry at most ${MAX_DELIVERIES_PER_ROUND} files.`,
    };
  }
  return { ok: true };
}

/**
 * ⚠️ THE PHANTOM-FILE FILTER, in ONE place.
 *
 * `uploadedAt` is NULL until the object is confirmed present in storage, and
 * `/api/videos/presign` creates its `Video` row BEFORE the bytes are PUT — so a
 * row really can point at an object that never arrived. A read path that does
 * not filter shows the creator a file whose download 404s. `PostEditAsset`
 * documents the same trap; both read paths call THIS, so neither can forget.
 *
 * Newest round first, then display order. The editor's OWN listing deliberately
 * does not use this: the person who uploaded a file is exactly the person who
 * should see that it did not finish.
 */
export function confirmedDeliveriesQuery(scheduledPostId: string) {
  return {
    where: { scheduledPostId, uploadedAt: { not: null } },
    orderBy: [
      { revisionNumber: "desc" as const },
      { sortOrder: "asc" as const },
      { createdAt: "asc" as const },
    ],
  };
}

/** `PostEditDelivery.sizeBytes` is an Int32 column; a BigInt source must fit. */
export function clampDeliverySizeBytes(raw: number | bigint): number {
  const n = typeof raw === "bigint" ? Number(raw) : raw;
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(Math.trunc(n), 2_147_483_647);
}
