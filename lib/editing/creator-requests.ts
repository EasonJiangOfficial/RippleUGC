/**
 * lib/editing/creator-requests.ts - THE CREATOR'S READ MODEL, plus "add the
 * delivered cut to my Post Planner".
 *
 * ==== PORTED FROM V2 `lib/editor/creator-requests.ts`. WHAT WAS CUT =========
 *   - `resolveCreatorEditRequestGate` and `EDIT_REQUEST_CREDIT_COST`. The whole
 *     function existed to answer "can they afford it": balance, required
 *     credits, the plan verdict, the trial's subsidised-edit budget. All four
 *     concepts are cut. `resolveEditingAccess` (lib/editing/session.ts) answers
 *     the only question left, which is whether they have an editor.
 *   - `creditsCharged` / `refundedAt` on the wire. No column, no display.
 *   - `batchGroupId`. The route that wrote it (`POST /api/posts/batch-plan`)
 *     does not exist on main, and the schema port dropped the column.
 *   - `hasLinkedAccountCampaign`. No such helper on main.
 *   - `createScheduledPostRow` / `ScheduleOrigin`. Main has no shared
 *     `ScheduledPost` creation chokepoint (`lib/scheduling/create.ts` does not
 *     exist here), so the create below mirrors `POST /api/posts/draft`, which
 *     is main's own planner-row shape, field for field.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { canCreatePost } from "@/lib/plan";
import { excludeCommunityCampaigns } from "@/lib/campaign-categories";
import { isOrgRootBrandCampaign } from "@/lib/campaigns/creator-scope";
import { INITIAL_TOP_SORT_ORDER } from "@/lib/planner/sort-order";
import {
  EDIT_REQUEST_CANCEL_REASON,
  EDIT_REQUEST_STATUS,
} from "@/lib/editing/requests";

// ===========================================================================
// THE CREATOR'S LIST
// ===========================================================================

export type CreatorRequestState =
  | "AVAILABLE"
  | "CLAIMED"
  | "DELIVERED"
  | "TIMED_OUT_UNCLAIMED"
  | "TIMED_OUT_UNDELIVERED"
  | "WITHDRAWN"
  | "CANCELLED";

/** Collapse (status, cancelReason) into the ONE word the creator sees. */
export function creatorRequestState(row: {
  status: string;
  cancelReason: string | null;
}): CreatorRequestState {
  if (row.status !== EDIT_REQUEST_STATUS.CANCELLED) {
    return row.status as CreatorRequestState;
  }
  switch (row.cancelReason) {
    case EDIT_REQUEST_CANCEL_REASON.CLAIM_TIMEOUT:
      return "TIMED_OUT_UNCLAIMED";
    case EDIT_REQUEST_CANCEL_REASON.DELIVERY_TIMEOUT:
      return "TIMED_OUT_UNDELIVERED";
    case EDIT_REQUEST_CANCEL_REASON.CREATOR:
      return "WITHDRAWN";
    default:
      return "CANCELLED";
  }
}

/**
 * How many remake rounds one row carries on the wire.
 *
 * Revisions are UNLIMITED (owner: "revisions dont cost money for editors so yes
 * unlimited free revisions"), so this is the bound that keeps "unlimited" from
 * meaning "an unbounded JSON payload per row on a page that loads a hundred
 * rows". `revisionCount` still reports the real total, so the page can say
 * "showing 10 of 23" rather than quietly implying there were ten.
 */
export const MAX_REVISIONS_ON_THE_WIRE = 10;

/** Bound on one page of the creator's own requests. */
export const MAX_CREATOR_REQUEST_ROWS = 100;

export interface CreatorRequestRow {
  id: string;
  state: CreatorRequestState;
  title: string | null;
  caption: string | null;
  notes: string | null;
  campaignId: string | null;
  referenceVideoId: string;
  referenceVideoType: string | null;
  referenceVideoSnapshot: unknown;
  assets: Array<{
    id: string;
    kind: string;
    filename: string;
    sizeBytes: number;
  }>;
  claimDeadlineAt: Date;
  deliveryDeadlineAt: Date | null;
  claimedAt: Date | null;
  deliveredAt: Date | null;
  deliveryNote: string | null;
  /** True once the editor has handed something back. Drives the Add button. */
  hasDelivery: boolean;
  reclaimCount: number;
  createdAt: Date;
  /** The "auto editing" toggle, which is the HUMAN editing service. */
  autoEdit: boolean;
  revisions: Array<{
    id: string;
    revisionNumber: number;
    note: string;
    createdAt: Date;
  }>;
  revisionCount: number;
  /** The planner row this request was RAISED FROM, or null when raised
   *  standalone and the planner row is minted later from the delivery. */
  scheduledPostId: string | null;
  /** Who delivered it. Null before a delivery, or if the editor account was
   *  deleted (`EditRequest.editor` is SetNull). */
  editor: { id: string; name: string | null } | null;
}

const CREATOR_SELECT = {
  id: true,
  status: true,
  cancelReason: true,
  title: true,
  caption: true,
  notes: true,
  campaignId: true,
  referenceVideoId: true,
  referenceVideoType: true,
  referenceVideoSnapshot: true,
  claimDeadlineAt: true,
  deliveryDeadlineAt: true,
  claimedAt: true,
  deliveredAt: true,
  deliveryNote: true,
  deliveredAssetPath: true,
  reclaimCount: true,
  createdAt: true,
  scheduledPostId: true,
  assets: {
    select: { id: true, kind: true, filename: true, sizeBytes: true },
    orderBy: { createdAt: "asc" },
  },
  revisions: {
    select: { id: true, revisionNumber: true, note: true, createdAt: true },
    orderBy: { revisionNumber: "desc" },
    take: MAX_REVISIONS_ON_THE_WIRE,
  },
  editor: { select: { id: true, name: true } },
  _count: { select: { revisions: true } },
} satisfies Prisma.EditRequestSelect;

/**
 * The creator's OWN requests, newest first.
 *
 * `creatorUserId` is in the `where` and is the ONLY scope. There is no id in
 * the payload for a caller to substitute, so this list cannot be widened by
 * anything a client sends.
 *
 * `autoEdit` is not a column on main (the schema port dropped V2's automated
 * stage), and the material/editor pairing means "has ingredients" is exactly
 * "the creator asked for an editor". It is derived here rather than stored, so
 * the two can never disagree.
 */
export async function listCreatorEditRequests(
  creatorUserId: string,
): Promise<CreatorRequestRow[]> {
  const rows = await prisma.editRequest.findMany({
    where: { creatorUserId },
    orderBy: { createdAt: "desc" },
    take: MAX_CREATOR_REQUEST_ROWS,
    select: CREATOR_SELECT,
  });

  return rows.map((row) => ({
    id: row.id,
    state: creatorRequestState(row),
    title: row.title,
    caption: row.caption,
    notes: row.notes,
    campaignId: row.campaignId,
    referenceVideoId: row.referenceVideoId,
    referenceVideoType: row.referenceVideoType,
    referenceVideoSnapshot: row.referenceVideoSnapshot,
    assets: row.assets,
    claimDeadlineAt: row.claimDeadlineAt,
    deliveryDeadlineAt: row.deliveryDeadlineAt,
    claimedAt: row.claimedAt,
    deliveredAt: row.deliveredAt,
    deliveryNote: row.deliveryNote,
    hasDelivery:
      row.status === EDIT_REQUEST_STATUS.DELIVERED &&
      Boolean(row.deliveredAssetPath),
    reclaimCount: row.reclaimCount,
    createdAt: row.createdAt,
    autoEdit: row.assets.length > 0,
    revisions: row.revisions,
    revisionCount: row._count.revisions,
    scheduledPostId: row.scheduledPostId,
    editor: row.editor,
  }));
}

// ===========================================================================
// THE CAMPAIGN PICKER
// ===========================================================================

export interface PostableCampaign {
  id: string;
  name: string;
  color: string | null;
  brandId: string | null;
}

/**
 * The campaigns a creator may actually post into.
 *
 * `userId` is the ownership term. Master campaigns, archived campaigns, the org
 * ROOT program row and community programs are all excluded, using main's own
 * predicates rather than a second opinion:
 *   - `isOrgRootBrandCampaign` (lib/campaigns/creator-scope.ts)
 *   - `excludeCommunityCampaigns` (lib/campaign-categories.ts) - a community is
 *     metrics-only, so it must not appear in any postable picker.
 */
export async function listPostableCampaigns(
  creatorUserId: string,
): Promise<PostableCampaign[]> {
  const campaigns = await prisma.campaign.findMany({
    where: { userId: creatorUserId, isMaster: false, archivedAt: null },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      name: true,
      color: true,
      brandId: true,
      userId: true,
      brand: { select: { id: true, orgType: true } },
    },
  });

  return excludeCommunityCampaigns(
    campaigns.filter((c) => !isOrgRootBrandCampaign(c)),
  ).map((c) => ({
    id: c.id,
    name: c.name,
    color: c.color,
    brandId: c.brandId,
  }));
}

// ===========================================================================
// ADD THE DELIVERED CUT TO THE POST PLANNER
// ===========================================================================

export type AddToPlannerResult =
  | { ok: true; scheduledPostId: string; created: boolean }
  | {
      ok: false;
      status: 400 | 403 | 404 | 409;
      reason:
        | "REQUEST_NOT_FOUND"
        | "NOT_DELIVERED"
        | "NO_DELIVERED_ASSET"
        | "CAMPAIGN_REQUIRED"
        | "CAMPAIGN_NOT_FOUND"
        | "POST_CAP";
      message: string;
    };

/** Advisory-lock key for one request's Add operation. */
export function addToPlannerLockKey(editRequestId: string): string {
  return `edit-request-add-to-planner:${editRequestId}`;
}

/** Default planner slot for a newly added row: today at 09:00, matching
 *  `POST /api/posts/draft`. */
function defaultScheduledAt(now: Date = new Date()): Date {
  const d = new Date(now);
  d.setHours(9, 0, 0, 0);
  return d;
}

/**
 * Turn a DELIVERED edit request into a Post Planner row.
 *
 * ==== IDEMPOTENT: A DOUBLE-CLICK CREATES ONE ROW ===========================
 * Two existing constraints are composed:
 *   1. `Video.storagePath` is `@unique`. The delivered asset has exactly one
 *      `Video` row, forever, so "has this delivery been added?" is answerable
 *      from data that already exists.
 *   2. A Postgres ADVISORY TRANSACTION LOCK on the request id serialises
 *      concurrent Adds. Without it two simultaneous calls could both read "no
 *      planner row yet" before either wrote one. The lock is `xact`-scoped, so
 *      it releases on commit or rollback and there is no unlock path to forget.
 *
 * ==== A REQUEST RAISED FROM A PLANNER ROW ALREADY HAS ONE ==================
 * `EditRequest.scheduledPostId` is non-null when the composer raised the
 * request against a post that already existed. Minting a second row would give
 * one video two planner entries: the planned one the creator has been looking
 * at, and a fresh empty one carrying the delivery. So it ATTACHES instead, and
 * only into an EMPTY video slot - a row that already has a video has been
 * worked on since, and silently overwriting it would destroy the creator's own
 * upload with no undo.
 *
 * ==== OWNERSHIP ============================================================
 * Three separate `userId` / `creatorUserId` terms, none of them from the
 * payload: the request read, the campaign lookup (via `listPostableCampaigns`,
 * which is the SAME function that produced the picker's options, so an option
 * that was offered is accepted and one that was not is refused), and the
 * `scheduledPostId` re-scope. `EditRequest.scheduledPostId` is SetNull on
 * delete, so it can go stale - a row that no longer exists or is no longer
 * theirs falls through to the create branch rather than being trusted.
 */
export async function addDeliveredEditToPlanner(args: {
  creatorUserId: string;
  editRequestId: string;
  campaignId: string;
  now?: Date;
}): Promise<AddToPlannerResult> {
  const campaignId = (args.campaignId ?? "").trim();
  if (!campaignId) {
    return {
      ok: false,
      status: 400,
      reason: "CAMPAIGN_REQUIRED",
      message: "Choose a campaign before adding this video to the planner.",
    };
  }

  const request = await prisma.editRequest.findFirst({
    where: { id: args.editRequestId, creatorUserId: args.creatorUserId },
    select: {
      id: true,
      status: true,
      title: true,
      caption: true,
      notes: true,
      referenceVideoId: true,
      referenceVideoType: true,
      referenceVideoSnapshot: true,
      deliveredAssetPath: true,
      scheduledPostId: true,
    },
  });
  if (!request) {
    return {
      ok: false,
      status: 404,
      reason: "REQUEST_NOT_FOUND",
      message: "Request not found.",
    };
  }
  if (request.status !== EDIT_REQUEST_STATUS.DELIVERED) {
    return {
      ok: false,
      status: 409,
      reason: "NOT_DELIVERED",
      message: "This request has not been delivered yet.",
    };
  }
  if (!request.deliveredAssetPath) {
    return {
      ok: false,
      status: 409,
      reason: "NO_DELIVERED_ASSET",
      message: "This delivery has no video attached.",
    };
  }

  const postable = await listPostableCampaigns(args.creatorUserId);
  const campaign = postable.find((c) => c.id === campaignId);
  if (!campaign) {
    return {
      ok: false,
      status: 404,
      reason: "CAMPAIGN_NOT_FOUND",
      message: "Campaign not found, archived, or not available for posting.",
    };
  }

  const assetPath = request.deliveredAssetPath;
  const scheduledAt = defaultScheduledAt(args.now ?? new Date());
  const description = request.caption ?? request.title ?? "";

  return prisma.$transaction<AddToPlannerResult>(async (tx) => {
    await tx.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${addToPlannerLockKey(
        args.editRequestId,
      )}, 0))`,
    );

    // The delivered object becomes a first-class Video, exactly once.
    let video = await tx.video.findUnique({
      where: { storagePath: assetPath },
      select: { id: true, userId: true },
    });
    if (!video) {
      try {
        video = await tx.video.create({
          data: {
            userId: args.creatorUserId,
            filename: assetPath.split("/").pop() ?? "edited-video",
            storagePath: assetPath,
            // The editor's delivered file is NOT re-verified here: sizing and
            // MIME for a DELIVERY belong to the editor-side deliver route,
            // which owns that upload. Recording a placeholder rather than a
            // client claim keeps this path from inventing a number it cannot
            // support.
            sizeBytes: BigInt(0),
            mimeType: "video/mp4",
          },
          select: { id: true, userId: true },
        });
      } catch (err) {
        // Under the advisory lock this is unreachable, since the loser of a
        // race waits and then FINDS the row above. Kept as defence in depth:
        // without it a P2002 escaping to the route turns a successful
        // concurrent Add into a 500 for the user whose click arrived second.
        if (
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === "P2002"
        ) {
          video = await tx.video.findUnique({
            where: { storagePath: assetPath },
            select: { id: true, userId: true },
          });
          if (!video) throw err;
        } else {
          throw err;
        }
      }
    }

    // Already added? Return that row. THIS is the idempotency. It matches on
    // EITHER column: `editedVideoId` is where a fresh add puts the cut, and
    // `videoId` is where it moves once the creator accepts it, so a second
    // click after an acceptance still returns the same row instead of minting a
    // duplicate.
    const existing = await tx.scheduledPost.findFirst({
      where: {
        userId: args.creatorUserId,
        OR: [{ editedVideoId: video.id }, { videoId: video.id }],
      },
      select: { id: true },
      orderBy: { createdAt: "asc" },
    });
    if (existing) {
      return { ok: true, scheduledPostId: existing.id, created: false };
    }

    // THE POST CAP, BEFORE EITHER MUTATING BRANCH. It used to sit below the
    // attach branch, so attaching a delivery onto a videoless draft admitted
    // work into the planner without `canCreatePost` ever running. The two
    // returns above are pure replays and are deliberately still ahead of it: a
    // replay admits nothing new.
    const planCheck = await canCreatePost(args.creatorUserId);
    if (!planCheck.allowed) {
      return {
        ok: false,
        status: 403,
        reason: "POST_CAP",
        message: planCheck.reason,
      };
    }

    if (request.scheduledPostId) {
      const planned = await tx.scheduledPost.findFirst({
        where: { id: request.scheduledPostId, userId: args.creatorUserId },
        select: { id: true, editedVideoId: true },
      });
      if (planned) {
        // ⚠️ THE CUT LANDS ON `editedVideoId`, NEVER ON `videoId`.
        // `videoId` is what the publish path posts, and on a row raised from
        // the composer it holds the creator's RAW clips. Writing the delivery
        // there would publish a cut the creator has not looked at, and
        // publishing the raw clips is what lib/posts/editor-hold.ts exists to
        // stop. `hasUnacceptedEdit` now holds this row until the creator
        // presses "Use this video" (EditorDeliveryCard), which is a plain
        // PATCH /api/posts/[id] { videoId } - the SAME accept step main's own
        // editor delivery already uses. One accept step, one hold, one path.
        //
        // Only an EMPTY delivery slot is filled, in the `where`, so two
        // concurrent deliveries cannot both win it and a cut the creator is
        // already looking at is never overwritten.
        if (!planned.editedVideoId) {
          await tx.scheduledPost.updateMany({
            where: {
              id: planned.id,
              userId: args.creatorUserId,
              editedVideoId: null,
            },
            data: {
              editedVideoId: video.id,
              editorDeliveredAt: args.now ?? new Date(),
              creativePhase: "FEEDBACK",
            },
          });
        }
        // `created: false`: no NEW planner row exists because of this call.
        return { ok: true, scheduledPostId: planned.id, created: false };
      }
    }

    const row = await tx.scheduledPost.create({
      data: {
        userId: args.creatorUserId,
        campaignId: campaign.id,
        // ⚠️ `videoId` STAYS NULL. A standalone request has no raw footage on
        // the planner, so the delivered cut is the only candidate - but it
        // still goes through the accept step, because the publish gate requires
        // a non-null `videoId` and only "Use this video" sets it. The result is
        // that a delivered-but-unaccepted cut is UNPUBLISHABLE by construction
        // here, not merely held by a predicate.
        editedVideoId: video.id,
        editorDeliveredAt: args.now ?? new Date(),
        description,
        script: request.notes ?? null,
        scheduledAt,
        status: "SCHEDULED",
        // The edit came back, so the creative work is done: the row lands in
        // the planner's editing-complete lane rather than NOT_STARTED.
        creativePhase: "FEEDBACK",
        referenceVideoId: request.referenceVideoId,
        referenceVideoType: request.referenceVideoType,
        ...(request.referenceVideoSnapshot != null
          ? {
              referenceVideoSnapshot:
                request.referenceVideoSnapshot as Prisma.InputJsonValue,
            }
          : {}),
        // Explicit sortOrder so the row never inherits the 0 sentinel, and a
        // ms offset so two clicks in one render frame get distinct values.
        // Mirrors POST /api/posts/draft.
        sortOrder: INITIAL_TOP_SORT_ORDER + (Date.now() % 1_000_000),
      },
      select: { id: true },
    });

    // Point the request at the row it produced. Without it a standalone
    // request stays "needs you" forever: the creator's queue derives
    // "already on the planner" from `EditRequest.scheduledPostId`.
    await tx.editRequest.update({
      where: { id: request.id },
      data: { scheduledPostId: row.id },
    });

    return { ok: true, scheduledPostId: row.id, created: true };
  });
}
