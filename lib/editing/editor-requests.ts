/**
 * THE EDITOR HALF OF THE EDITING LOOP.
 *
 * Without this file every `EditRequest` was created AVAILABLE and stayed there
 * forever: nothing could claim one, nothing could deliver against one, and
 * `GET /api/editing/requests/[id]/delivery` (which needs DELIVERED plus a
 * stored path) therefore 404'd every single time. The creator could send, and
 * nothing could ever come back.
 *
 * ==== ONE ASSIGNED EDITOR, NOT V2's MARKETPLACE ============================
 * Owner: *"auto editing just means the editor gets the video and edits it and
 * gives it to the creator"*. So there is no open pool, no competing claim, no
 * capacity lock and no editor application. Scope is main's own
 * `requireEditor()` -> `creatorUserIds`, the per-seat double-scoped union of
 * this editor's assigned students (lib/editor/auth.ts). A request from a
 * creator outside that set does not appear and cannot be acted on.
 *
 * CLAIM survives anyway, and is not marketplace residue: it is what stamps
 * `editorUserId` (so the creator can see WHO has it) and starts the delivery
 * clock. It is a compare-and-set, so a creator with two assigned editors still
 * gets exactly one owner per round.
 *
 * ==== THE DELIVERED FILE IS A `Video` ROW, NOT A RAW KEY ===================
 * The editor uploads through `uploadVideoFile`, the same uploader everyone
 * else on main uses, and hands over the resulting id. `deliveredAssetPath`
 * stores that row's server-owned `storagePath`. This mirrors main's existing
 * delivery (`PATCH /api/editor/videos/[id] { action: "FINISH", deliveredVideoId }`),
 * so there is ONE way an editor gets a cut back to a creator.
 */
import { prisma } from "@/lib/prisma";
import { createSignedDownloadUrl } from "@/lib/storage";
import {
  EDIT_REQUEST_ASSET_URL_TTL_SECONDS,
  EDIT_REQUEST_DELIVERY_WINDOW_MS,
  EDIT_REQUEST_STATUS,
} from "@/lib/editing/requests";

/** Bound on one page of an editor's board. */
export const MAX_EDITOR_REQUEST_ROWS = 100;

export interface EditorRequestRow {
  id: string;
  status: string;
  title: string | null;
  caption: string | null;
  notes: string | null;
  referenceVideoId: string;
  referenceVideoType: string | null;
  creator: { id: string; name: string | null };
  /** Mine to work on, or another editor's. Drives the buttons. */
  mine: boolean;
  claimedAt: string | null;
  deliveredAt: string | null;
  deliveryDeadlineAt: string | null;
  createdAt: string;
  /** The creator's raw clips, each with a short-lived download link. */
  assets: Array<{
    id: string;
    filename: string;
    kind: string;
    sizeBytes: number;
    url: string | null;
  }>;
  /** Remake rounds, newest first. The editor needs the latest note most. */
  revisions: Array<{ revisionNumber: number; note: string; createdAt: string }>;
}

/**
 * Every open job from this editor's assigned creators, plus what they already
 * delivered.
 *
 * `creatorUserIds` comes from `requireEditor()` and is the ONLY scope. It is
 * never read from a payload, so this list cannot be widened by a caller.
 * A CANCELLED request is excluded: there is nothing for an editor to do on one.
 */
export async function listEditorEditRequests(
  editorUserId: string,
  creatorUserIds: readonly string[],
  brandIds: readonly string[],
): Promise<EditorRequestRow[]> {
  if (creatorUserIds.length === 0 || brandIds.length === 0) return [];

  // ORG SCOPE, PER SEAT — the same fence lib/editor/pool-queue.ts puts on
  // EditTask, and for the same reason lib/editor/auth.ts spells out: a FLAT
  // `brandId: { in: brandIds }` lets a request filed under org A pair with a
  // membership in org B and leaks one org's raw clips (which this very function
  // hands out as signed download URLs) to the other org's editor. Each disjunct
  // pins the request's org and the creator's membership to the SAME seat.
  //
  // `brandId: null` is its own disjunct and is NOT a hole: a null brand is a
  // request the creator filed against no org at all (own content, no campaign),
  // and `creatorUserIds` above has already fenced that to this editor's own
  // assigned students. Dropping it would instead empty the board, because every
  // request written today carries a null brandId.
  const rows = await prisma.editRequest.findMany({
    where: {
      creatorUserId: { in: [...creatorUserIds] },
      status: { not: EDIT_REQUEST_STATUS.CANCELLED },
      OR: [
        { brandId: null },
        ...brandIds.map((seatBrandId) => ({
          brandId: seatBrandId,
          creator: { creatorMemberships: { some: { brandId: seatBrandId } } },
        })),
      ],
    },
    orderBy: { createdAt: "desc" },
    take: MAX_EDITOR_REQUEST_ROWS,
    select: {
      id: true,
      status: true,
      title: true,
      caption: true,
      notes: true,
      referenceVideoId: true,
      referenceVideoType: true,
      editorUserId: true,
      claimedAt: true,
      deliveredAt: true,
      deliveryDeadlineAt: true,
      createdAt: true,
      creator: { select: { id: true, name: true } },
      assets: {
        select: {
          id: true,
          filename: true,
          kind: true,
          sizeBytes: true,
          storagePath: true,
        },
        orderBy: { createdAt: "asc" },
      },
      revisions: {
        select: { revisionNumber: true, note: true, createdAt: true },
        orderBy: { revisionNumber: "desc" },
        take: 10,
      },
    },
  });

  return Promise.all(
    rows.map(async (row) => ({
      id: row.id,
      status: row.status,
      title: row.title,
      caption: row.caption,
      notes: row.notes,
      referenceVideoId: row.referenceVideoId,
      referenceVideoType: row.referenceVideoType,
      creator: row.creator,
      mine: row.editorUserId === editorUserId,
      claimedAt: row.claimedAt?.toISOString() ?? null,
      deliveredAt: row.deliveredAt?.toISOString() ?? null,
      deliveryDeadlineAt: row.deliveryDeadlineAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      assets: await Promise.all(
        row.assets.map(async (asset) => ({
          id: asset.id,
          filename: asset.filename,
          kind: asset.kind,
          sizeBytes: asset.sizeBytes,
          // Signed here rather than on click: an editor opens every clip on a
          // job, so a per-clip round trip buys nothing. A failure is a null
          // link and a row that still renders, never a 500 on the whole board.
          url: await createSignedDownloadUrl(
            asset.storagePath,
            EDIT_REQUEST_ASSET_URL_TTL_SECONDS,
          ).catch(() => null),
        })),
      ),
      revisions: row.revisions.map((r) => ({
        revisionNumber: r.revisionNumber,
        note: r.note,
        createdAt: r.createdAt.toISOString(),
      })),
    })),
  );
}

export type EditorActionResult =
  | { ok: true }
  | { ok: false; status: 400 | 403 | 404 | 409; message: string };

/**
 * The editor takes the job on.
 *
 * A compare-and-set on (id, creatorUserId IN my students, status=AVAILABLE).
 * The `creatorUserId` term IS the IDOR guard, and it is the same set
 * `requireEditor` resolved, so an id outside this editor's assignments matches
 * zero rows and comes back as a 404 that never confirms the id exists.
 */
export async function claimEditRequestByEditor(
  editRequestId: string,
  editorUserId: string,
  creatorUserIds: readonly string[],
  now: Date = new Date(),
): Promise<EditorActionResult> {
  if (creatorUserIds.length === 0) {
    return { ok: false, status: 404, message: "Request not found." };
  }
  const claimed = await prisma.editRequest.updateMany({
    where: {
      id: editRequestId,
      creatorUserId: { in: [...creatorUserIds] },
      status: EDIT_REQUEST_STATUS.AVAILABLE,
    },
    data: {
      status: EDIT_REQUEST_STATUS.CLAIMED,
      editorUserId,
      claimedAt: now,
      deliveryDeadlineAt: new Date(
        now.getTime() + EDIT_REQUEST_DELIVERY_WINDOW_MS,
      ),
    },
  });
  if (claimed.count > 0) return { ok: true };

  const row = await prisma.editRequest.findFirst({
    where: { id: editRequestId, creatorUserId: { in: [...creatorUserIds] } },
    select: { status: true, editorUserId: true },
  });
  if (!row) return { ok: false, status: 404, message: "Request not found." };
  if (row.editorUserId === editorUserId) return { ok: true };
  return {
    ok: false,
    status: 409,
    message: "Another editor has already taken this job on.",
  };
}

/**
 * The editor hands the finished cut back.
 *
 * Two ownership proofs, neither of them from the payload:
 *   1. The `Video` row must be one THIS editor uploaded (`userId` in the
 *      `where`), so a delivered path can never name somebody else's object.
 *   2. The request must be CLAIMED BY THIS EDITOR and belong to one of their
 *      assigned creators, as a compare-and-set.
 *
 * Re-delivery after a remake works with no extra branch: `requestEditRevision`
 * flips the row back to AVAILABLE, the editor claims it again, and this runs
 * unchanged against the new round.
 *
 * IT ALSO LANDS ON THE POST ROW, when the request was raised from one. Owner:
 * *"The creators should see it on their post row or their editor page, like the
 * editing page in the queue"*. The /editing queue read this off the EditRequest
 * already; the linked `ScheduledPost` learned nothing until the creator went to
 * /editing and pressed "Add to planner", so the post the request was raised
 * FROM sat there showing nothing had come back.
 *
 * ⚠️ IT LANDS ON `editedVideoId`, NEVER ON `videoId`, and only into an EMPTY
 * slot. `videoId` is what the publish path posts and on a composer-raised row it
 * holds the creator's RAW clips; writing there would publish a cut nobody has
 * looked at. The creator still presses "Use this video" — that accept step is
 * the whole point of lib/posts/editor-hold.ts and it is deliberately not
 * skipped here.
 */
export async function deliverEditRequestByEditor(args: {
  editRequestId: string;
  editorUserId: string;
  creatorUserIds: readonly string[];
  deliveredVideoId: string;
  note?: string | null;
  now?: Date;
}): Promise<EditorActionResult> {
  if (args.creatorUserIds.length === 0) {
    return { ok: false, status: 404, message: "Request not found." };
  }

  const video = await prisma.video.findFirst({
    where: { id: args.deliveredVideoId, userId: args.editorUserId },
    select: { storagePath: true },
  });
  if (!video) {
    return {
      ok: false,
      status: 400,
      message: "That video could not be verified. Upload the cut again.",
    };
  }

  const now = args.now ?? new Date();
  const delivered = await prisma.$transaction(async (tx) => {
    const flipped = await tx.editRequest.updateMany({
      where: {
        id: args.editRequestId,
        creatorUserId: { in: [...args.creatorUserIds] },
        editorUserId: args.editorUserId,
        status: EDIT_REQUEST_STATUS.CLAIMED,
      },
      data: {
        status: EDIT_REQUEST_STATUS.DELIVERED,
        deliveredAt: now,
        deliveredAssetPath: video.storagePath,
        deliveryNote: (args.note ?? "").trim() || null,
      },
    });
    if (flipped.count === 0) return flipped;

    // The post the request was raised from, if there was one. Read with the
    // request id AND the assigned-creator set, so nothing here is taken from
    // the editor's payload.
    const link = await tx.editRequest.findFirst({
      where: {
        id: args.editRequestId,
        creatorUserId: { in: [...args.creatorUserIds] },
      },
      select: { scheduledPostId: true, creatorUserId: true },
    });
    if (link?.scheduledPostId) {
      await tx.scheduledPost.updateMany({
        // `editedVideoId: null` in the WHERE, not just in the data: a cut the
        // creator is already looking at is never overwritten, and two
        // concurrent deliveries cannot both win the slot.
        where: {
          id: link.scheduledPostId,
          userId: link.creatorUserId,
          editedVideoId: null,
        },
        data: {
          editedVideoId: args.deliveredVideoId,
          editorDeliveredAt: now,
          creativePhase: "FEEDBACK",
        },
      });
    }
    return flipped;
  });
  if (delivered.count > 0) return { ok: true };

  const row = await prisma.editRequest.findFirst({
    where: {
      id: args.editRequestId,
      creatorUserId: { in: [...args.creatorUserIds] },
    },
    select: { status: true, editorUserId: true },
  });
  if (!row) return { ok: false, status: 404, message: "Request not found." };
  if (row.editorUserId !== args.editorUserId) {
    return {
      ok: false,
      status: 403,
      message: "This job belongs to another editor.",
    };
  }
  return {
    ok: false,
    status: 409,
    message: "Take this job on before delivering a cut for it.",
  };
}
