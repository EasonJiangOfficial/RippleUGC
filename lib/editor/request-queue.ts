/**
 * lib/editor/request-queue.ts — the marketplace pool READ MODEL.
 *
 * The EditRequest analogue of lib/editor/pool-queue.ts. FOUR buckets:
 *   `available` — anyone in scope may claim;
 *   `claimed`   — your own, in progress;
 *   `delivered` — your own, finished (so an editor can see their own recent work);
 *   `lapsed`    — Q14 timeouts, in scope, recent.
 *
 * ═══ THE READ AND THE CLAIM SHARE ONE SCOPE PREDICATE ══════════════════════
 * All four use `editRequestScopeWhere` (lib/editor/scope.ts). That is deliberate
 * and load-bearing: if the read were broader than the claim, editors would see
 * work they cannot take; if it were narrower, a request would be claimable but
 * invisible. A `null` scope means "reaches nothing" and yields EMPTY buckets —
 * never an unfiltered query.
 *
 * ═══ WHY `lapsed` EXISTS, AND WHY IT CARRIES THE CANCEL REASON ═════════════
 * Q14 produces TWO outcomes that a "cancelled" row would flatten into one:
 *
 *   CLAIM_TIMEOUT    — nobody claimed it inside the window. Nothing was owed and
 *                      no editor is implicated; the pool simply had demand it did
 *                      not serve, which is the leading indicator Q16 says to
 *                      watch ("watch claim rate").
 *   DELIVERY_TIMEOUT — an editor DID claim it and then never delivered. That is
 *                      an accountability event, and if it was YOUR claim you need
 *                      to be told so rather than seeing a grey row.
 *
 * `cancelReason` is therefore surfaced verbatim rather than mapped to a single
 * "cancelled" flag, and `mine` distinguishes "an editor missed this" from
 * "you missed this". `lib/editor/__tests__/marketplace-request-queue.test.ts`
 * asserts the two never collapse.
 *
 * A CANCELLED request was already visible to everyone in scope while it was
 * AVAILABLE, so showing it after it lapses reveals nothing new — but it is still
 * bounded to `LAPSED_WINDOW_MS` so the surface is a recent-activity view rather
 * than an unbounded archive of other people's cancellations.
 *
 * ═══ FIELD WHITELIST ═══════════════════════════════════════════════════════
 * An explicit `select`, mirroring the pool-queue discipline, so a future column on
 * `EditRequest` cannot silently start leaking to editors. The creator's identity
 * is included (an editor must know whose video this is) but nothing about the
 * creator's plan, balance, or credits is — the marketplace must not expose one
 * user's billing state to another user. `deliveredAssetPath` is reduced to the
 * boolean `hasDelivery` for the same reason: a storage key is not something a
 * list view needs.
 */
import { prisma } from "@/lib/prisma";
import { currentDeliveredVideoCount, currentDeliveryPaths } from "@/lib/editor/delivery-state";
import {
  editRequestScopeWhere,
  resolveEditorScope,
} from "@/lib/editor/scope";
import {
  activeJobKeys,
  countActiveClaims,
  toCapacity,
  type EditorCapacity,
} from "@/lib/editor/capacity";
import { EDIT_REQUEST_STATUS } from "@/lib/editor/requests";

/** Cap each bucket, matching pool-queue's MAX_ROWS. */
export const MAX_REQUEST_ROWS = 200;

/** Smaller caps for the two retrospective buckets — they are context, not work. */
export const MAX_HISTORY_ROWS = 50;

/** How far back the `lapsed` bucket looks. Recent activity, not an archive. */
export const LAPSED_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export interface EditorRequestRow {
  id: string;
  /** `null` once the creator has deleted their account — the request detaches
   *  and survives (`EditRequest.creator` is `onDelete: SetNull`). Only ever
   *  null on a DELIVERED or CANCELLED row: outstanding work blocks the delete. */
  creatorUserId: string | null;
  creatorName: string | null;
  /** The creator's avatar, so the job card can carry a real byline. Owner,
   *  2026-08-27: *"it shoudnt say max creator it should have the creator name
   *  with their profile picture"*. */
  creatorImage: string | null;
  brandId: string | null;
  campaignId: string | null;
  title: string | null;
  caption: string | null;
  notes: string | null;
  referenceVideoId: string;
  referenceVideoType: string | null;
  referenceVideoSnapshot: unknown;
  /**
   * EVERY file the creator handed over, from BOTH tables that hold one.
   *
   * ⚠️ NOT `_count.assets`. That counts `EditRequestAsset`, which the composer's
   * pool hand-off never writes — it passes `scheduledPostId` and no `assets`, so
   * the clips live in `PostEditAsset` keyed by the post. Counting one table made
   * every composer-raised job say "no ingredients attached" on the card and "No
   * material attached" in the slideout while the footage sat one join away. The
   * count and `lib/editor/asset-bundle.ts` now read the SAME two sources, so the
   * number on the card and the list behind the download button cannot disagree.
   */
  assetCount: number;
  videoCount: number;
  /** This viewer's live, recorded editor earning; never a current-rate estimate. */
  recordedEditorPayCents: number | null;
  deliveredVideoCount: number;
  /** Previous cuts for the assigned editor's revision work only. */
  deliveries: Array<{ index: number; assetPath: string }>;
  /** The planner row this request was raised from, or `null` for a /editing
   *  request. Carried so a surface can reach the post's own material. */
  scheduledPostId: string | null;
  status: string;
  /** Q14 — which timeout produced a CANCELLED row. `null` on live rows. */
  cancelReason: string | null;
  cancelledAt: Date | null;
  claimedAt: Date | null;
  claimDeadlineAt: Date;
  deliveryDeadlineAt: Date | null;
  deliveredAt: Date | null;
  deliveryNote: string | null;
  /** TRUE ⇒ a finished cut is attached. The storage key itself is NOT exposed. */
  hasDelivery: boolean;
  /** TRUE ⇒ this row's editor is the viewer. Distinguishes "someone abandoned
   *  this" from "YOU abandoned this" on a lapsed row. */
  mine: boolean;
  /** How many times this request has been abandoned and re-offered (Q14). */
  reclaimCount: number;
  /**
   * ═══ THE CREATOR ASKED FOR THIS AGAIN, AND WHY ═══════════════════════════
   * A remake (`requestEditRevision`) flips the request back to CLAIMED with a
   * FRESH delivery deadline and records the creator's words on
   * `EditRequestRevision` — a table NO editor surface read. So round two
   * arrived on the editor's board looking exactly like a fresh claim: same
   * brief, same clock, no round number, and no sign of the feedback the whole
   * remake exists to convey. The editor's only route to it was the inbox
   * notification, which is not a work surface.
   *
   * `revisionCount` is 0 on a first delivery and is what tells the two apart;
   * `latestRevisionNote` is the newest round's note. The creator's own planner
   * row already surfaces the named rail's equivalent this way
   * (`ViewerPlannerPost.latestRevisionNote`), so this is the pool rail catching
   * up rather than a new idea.
   */
  revisionCount: number;
  latestRevisionNote: string | null;
  createdAt: Date;
  /**
   * ═══ WHEN THE CREATOR HAS THIS SCHEDULED TO GO LIVE ══════════════════════
   * Owner, 2026-08-08: *"for jobs editors should be able to see when the creator
   * has it scheduled and it should tell them how much time they have to edit
   * it."*
   *
   * Joined from `EditRequest.scheduledPostId → ScheduledPost.scheduledAt`. NO
   * schema change was needed — a sibling lane added that column so the
   * composer's Plan path could link a request to the planner row it was raised
   * from, which puts the creator's intended publish instant exactly one join
   * away.
   *
   * ⚠️ `null` IS THE COMMON CASE AND MEANS "NOT SCHEDULED", NEVER "unknown" or
   * "now". Every request raised from the old standalone /editing board has no
   * planner row at all (Q12.6 mints one LATER, from the delivered video), and
   * `onDelete: SetNull` clears the link if the creator deletes the post. Both
   * are ordinary states, and the board is required to render them as such rather
   * than as an absent or wrong clock.
   *
   * A UTC instant on the wire. The board renders it in the VIEWER's zone (an
   * editor is routinely not in the creator's), and the emails render it as
   * explicit UTC because an email has no client-side `Intl`.
   */
  scheduledAt: Date | null;
}

export interface EditorRequestQueue {
  available: EditorRequestRow[];
  claimed: EditorRequestRow[];
  delivered: EditorRequestRow[];
  lapsed: EditorRequestRow[];
  /** Surfaced so the UI can explain an empty queue truthfully. */
  scope: { globalScope: boolean; active: boolean; actingBrandId: string | null };
  /**
   * ═══ THE 6-JOB CAP, COUNTED BY THE SERVER ════════════════════════════════
   * Owner, 2026-08-08: *"editors cant have more than 6 jobs active in their
   * queue."*
   *
   * ⚠️ THIS IS NOT `claimed.length`, AND THE DIFFERENCE IS THE WHOLE POINT.
   * `claimed` is SCOPE-FILTERED and capped at `MAX_REQUEST_ROWS`; the cap counts
   * every CLAIMED row with this editor's id on it, scope or no scope, because a
   * job claimed before an admin changed their scope still occupies their time
   * (see lib/editor/capacity.ts). The client-side tally is therefore the MORE
   * PERMISSIVE of the two, and this repo has already been bitten by a client
   * control being more permissive than its server. The board reads THIS.
   */
  capacity: EditorCapacity;
  /** Linked posts already occupying this editor's slot; same-post claims add no job. */
  activeScheduledPostIds?: string[];
}

const SELECT = {
  id: true,
  creatorUserId: true,
  brandId: true,
  campaignId: true,
  title: true,
  caption: true,
  notes: true,
  referenceVideoId: true,
  referenceVideoType: true,
  referenceVideoSnapshot: true,
  status: true,
  cancelReason: true,
  cancelledAt: true,
  editorUserId: true,
  claimedAt: true,
  claimDeadlineAt: true,
  deliveryDeadlineAt: true,
  deliveredAt: true,
  deliveredAssetPath: true,
  videoCount: true,
  plannedPostIds: true,
  deliveredVideoCount: true,
  deliveries: { select: { index: true, assetPath: true }, orderBy: { index: "asc" } },
  deliveryNote: true,
  reclaimCount: true,
  // The NEWEST round only, plus the true total. One row per request, not the
  // whole history: a list view needs "there is a round 3, and here is what it
  // said", and `EditRequestRevision` is indexed on
  // `[editRequestId, createdAt]` for exactly this read.
  _count: { select: { assets: true, revisions: true } },
  revisions: {
    select: { revisionNumber: true, note: true },
    orderBy: { revisionNumber: "desc" },
    take: 1,
  },
  createdAt: true,
  // ⚠️ A FIELD WHITELIST, NOT AN `include`. `image` joined `name` on
  // 2026-08-27 for the job card's byline; it is the SAME CLASS OF FACT as the
  // name already exposed here — the public identity the creator presents to
  // the editor they are hiring — and nothing else about the creator crosses
  // this boundary. Adding a field here is a deliberate act, never a default.
  creator: { select: { name: true, image: true } },
  // The creator's intended publish instant, one join away via the planner link.
  // A nested `select` (not `include`) so the field whitelist discipline this
  // module's docblock describes still holds across the relation: an editor gets
  // the scheduled time and nothing else about the creator's post.
  scheduledPostId: true,
  // ⚠️ THE FILTERED COUNT IS THE POINT, not the `scheduledAt` it came for.
  // `uploadedAt: null` is an abandoned presign — it counts against the creator's
  // caps but is NOT offered to an editor (see PostEditAsset's docblock and
  // `GET /api/editor/posts/[id]/edit-assets`), so counting it here would promise
  // a file the download list then refuses to show.
  scheduledPost: {
    select: {
      scheduledAt: true,
      _count: { select: { editAssets: { where: { uploadedAt: { not: null } } } } },
    },
  },
} as const;

type Row = {
  id: string;
  /** ⚠️ NULLABLE, and it MUST stay that way here. This type is applied with an
   *  `as unknown as Row[]` cast below, so a non-null declaration would be a lie
   *  `tsc` cannot see through — the compiler would stop reporting every
   *  downstream consumer of a detached request. See EditorRequestRow. */
  creatorUserId: string | null;
  brandId: string | null;
  campaignId: string | null;
  title: string | null;
  caption: string | null;
  notes: string | null;
  referenceVideoId: string;
  referenceVideoType: string | null;
  referenceVideoSnapshot: unknown;
  status: string;
  cancelReason: string | null;
  cancelledAt: Date | null;
  editorUserId: string | null;
  claimedAt: Date | null;
  claimDeadlineAt: Date;
  deliveryDeadlineAt: Date | null;
  deliveredAt: Date | null;
  deliveredAssetPath: string | null;
  videoCount: number;
  plannedPostIds?: unknown;
  deliveredVideoCount: number;
  deliveries: Array<{ index: number; assetPath: string }>;
  deliveryNote: string | null;
  reclaimCount: number;
  revisions?: Array<{ revisionNumber: number; note: string }> | null;
  createdAt: Date;
  creator?: { name: string | null; image?: string | null } | null;
  scheduledPostId: string | null;
  scheduledPost?:
    | { scheduledAt: Date | null; _count?: { editAssets: number } | null }
    | null;
  _count?: { assets: number; revisions?: number } | null;
};

function toRow(r: Row, viewerUserId: string): EditorRequestRow {
  return {
    id: r.id,
    creatorUserId: r.creatorUserId,
    creatorName: r.creator?.name ?? null,
    creatorImage: r.creator?.image ?? null,
    brandId: r.brandId,
    campaignId: r.campaignId,
    title: r.title,
    caption: r.caption,
    notes: r.notes,
    referenceVideoId: r.referenceVideoId,
    referenceVideoType: r.referenceVideoType,
    referenceVideoSnapshot: r.referenceVideoSnapshot ?? null,
    // The UNION of both tables — see `EditorRequestRow.assetCount`.
    assetCount:
      (r._count?.assets ?? 0) + (r.plannedPostIds ? 0 : (r.scheduledPost?._count?.editAssets ?? 0)),
    videoCount: r.videoCount ?? 1,
    recordedEditorPayCents: null,
    deliveredVideoCount: currentDeliveredVideoCount(r),
    deliveries: r.editorUserId === viewerUserId
      ? currentDeliveryPaths(r)
      : [],
    scheduledPostId: r.scheduledPostId ?? null,
    status: r.status,
    cancelReason: r.cancelReason ?? null,
    cancelledAt: r.cancelledAt,
    claimedAt: r.claimedAt,
    claimDeadlineAt: r.claimDeadlineAt,
    deliveryDeadlineAt: r.deliveryDeadlineAt,
    deliveredAt: r.deliveredAt,
    deliveryNote: r.deliveryNote,
    hasDelivery: Boolean(r.deliveredAssetPath),
    mine: r.editorUserId === viewerUserId,
    reclaimCount: r.reclaimCount,
    revisionCount: r._count?.revisions ?? 0,
    latestRevisionNote: r.revisions?.[0]?.note ?? null,
    createdAt: r.createdAt,
    // `?? null` collapses "no planner row" and "planner row with no time" into
    // the one state the board knows how to render. Both genuinely mean "the
    // creator has not committed to a publish instant for this".
    scheduledAt: r.scheduledPost?.scheduledAt ?? null,
  };
}

export async function getEditorRequestQueue(
  editorUserId: string,
  actingBrandId: string | null,
  now: Date = new Date(),
): Promise<EditorRequestQueue> {
  const scope = await resolveEditorScope(editorUserId, actingBrandId);
  const scopeWhere = editRequestScopeWhere(scope);
  const meta = {
    globalScope: scope.globalScope,
    active: scope.active,
    actingBrandId: scope.actingBrandId,
  };

  // Reaches nothing ⇒ EMPTY, never an unfiltered read.
  if (!scopeWhere) {
    // ⚠️ THE CAPACITY IS STILL COUNTED FOR AN OUT-OF-SCOPE EDITOR, not faked to
    // zero. An admin who revokes a seat does NOT release that editor's claims
    // (lib/editor/provisioning.ts leaves them to the Q14 sweep on purpose), so
    // "you reach nothing" and "you hold nothing" are different facts and
    // reporting 0 here would be a lie the board would then render.
    return {
      available: [],
      claimed: [],
      delivered: [],
      lapsed: [],
      scope: meta,
      capacity: toCapacity(await countActiveClaims(editorUserId)),
    };
  }

  const lapsedSince = new Date(now.getTime() - LAPSED_WINDOW_MS);

  const [activeKeys, available, claimed, delivered, lapsed] = await Promise.all([
    // The SERVER's count, on the same predicate the claim gate enforces
    // against. Deliberately NOT derived from the `claimed` bucket below — see
    // `EditorRequestQueue.capacity`.
    activeJobKeys(editorUserId),
    prisma.editRequest.findMany({
      where: { status: EDIT_REQUEST_STATUS.AVAILABLE, ...scopeWhere },
      select: SELECT,
      // Oldest first — a marketplace must not let new work jump the queue.
      orderBy: { createdAt: "asc" },
      take: MAX_REQUEST_ROWS,
    }),
    prisma.editRequest.findMany({
      // Own claims only, AND still in scope.
      where: { status: EDIT_REQUEST_STATUS.CLAIMED, editorUserId, ...scopeWhere },
      select: SELECT,
      orderBy: { claimedAt: "asc" },
      take: MAX_REQUEST_ROWS,
    }),
    prisma.editRequest.findMany({
      // Own deliveries only. Another editor's finished work is not this
      // editor's business, so unlike `lapsed` this bucket is owner-scoped.
      where: {
        status: EDIT_REQUEST_STATUS.DELIVERED,
        editorUserId,
        ...scopeWhere,
      },
      select: SELECT,
      orderBy: { deliveredAt: "desc" },
      take: MAX_HISTORY_ROWS,
    }),
    prisma.editRequest.findMany({
      // Q14 timeouts in scope, recent. NOT owner-scoped: a CLAIM_TIMEOUT row
      // never had an editor at all, so scoping this bucket to `editorUserId`
      // would make one of the two Q14 outcomes permanently invisible here.
      where: {
        status: EDIT_REQUEST_STATUS.CANCELLED,
        cancelReason: { in: ["CLAIM_TIMEOUT", "DELIVERY_TIMEOUT"] },
        cancelledAt: { gte: lapsedSince },
        ...scopeWhere,
      },
      select: SELECT,
      orderBy: { cancelledAt: "desc" },
      take: MAX_HISTORY_ROWS,
    }),
  ]);

  // Claim records an earning at the then-current rate. Read only the viewer's
  // live accruals for their own work; an old or forfeited accrual is not pay.
  const ownWork = [...(claimed as unknown as Row[]), ...(delivered as unknown as Row[])];
  const earnings = ownWork.length ? await prisma.editorEarning.findMany({
    where: {
      editRequestId: { in: ownWork.map((row) => row.id) },
      editorUserId,
      forfeitedAt: null,
      status: { not: "FORFEITED" },
    },
    select: { editRequestId: true, amountCents: true },
  }) : [];
  const recordedPayByRequest = new Map(earnings.map((earning) => [earning.editRequestId, earning.amountCents]));
  const ownRow = (row: Row): EditorRequestRow => ({
    ...toRow(row, editorUserId),
    recordedEditorPayCents: row.editorUserId === editorUserId
      ? (recordedPayByRequest.get(row.id) ?? null)
      : null,
  });

  return {
    available: (available as unknown as Row[]).map((r) => toRow(r, editorUserId)),
    claimed: (claimed as unknown as Row[]).map(ownRow),
    delivered: (delivered as unknown as Row[]).map(ownRow),
    lapsed: (lapsed as unknown as Row[]).map((r) => toRow(r, editorUserId)),
    scope: meta,
    capacity: toCapacity(activeKeys.size),
    activeScheduledPostIds: [...activeKeys].filter((key) => key.startsWith("post:")).map((key) => key.slice(5)),
  };
}

/**
 * The CREATOR's own view of their requests. Scoped to `creatorUserId` — a creator
 * can only ever see their own, and never who else is in the pool.
 */
export async function getCreatorRequests(
  creatorUserId: string,
): Promise<EditorRequestRow[]> {
  const rows = await prisma.editRequest.findMany({
    where: { creatorUserId },
    select: SELECT,
    orderBy: { createdAt: "desc" },
    take: MAX_REQUEST_ROWS,
  });
  // `mine` is an EDITOR-side notion; from the creator's seat it is meaningless,
  // so the viewer id is deliberately one that can never match an editor.
  return (rows as unknown as Row[]).map((r) => toRow(r, ""));
}
