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
import {
  editRequestScopeWhere,
  resolveEditorScope,
} from "@/lib/editor/scope";
import { EDIT_REQUEST_STATUS } from "@/lib/editor/requests";

/** Cap each bucket, matching pool-queue's MAX_ROWS. */
export const MAX_REQUEST_ROWS = 200;

/** Smaller caps for the two retrospective buckets — they are context, not work. */
export const MAX_HISTORY_ROWS = 50;

/** How far back the `lapsed` bucket looks. Recent activity, not an archive. */
export const LAPSED_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export interface EditorRequestRow {
  id: string;
  creatorUserId: string;
  creatorName: string | null;
  brandId: string | null;
  campaignId: string | null;
  title: string | null;
  caption: string | null;
  notes: string | null;
  referenceVideoId: string;
  referenceVideoType: string | null;
  referenceVideoSnapshot: unknown;
  assetCount: number;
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
  createdAt: Date;
}

export interface EditorRequestQueue {
  available: EditorRequestRow[];
  claimed: EditorRequestRow[];
  delivered: EditorRequestRow[];
  lapsed: EditorRequestRow[];
  /** Surfaced so the UI can explain an empty queue truthfully. */
  scope: { globalScope: boolean; active: boolean; actingBrandId: string | null };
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
  deliveryNote: true,
  reclaimCount: true,
  createdAt: true,
  creator: { select: { name: true } },
  _count: { select: { assets: true } },
} as const;

type Row = {
  id: string;
  creatorUserId: string;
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
  deliveryNote: string | null;
  reclaimCount: number;
  createdAt: Date;
  creator?: { name: string | null } | null;
  _count?: { assets: number } | null;
};

function toRow(r: Row, viewerUserId: string): EditorRequestRow {
  return {
    id: r.id,
    creatorUserId: r.creatorUserId,
    creatorName: r.creator?.name ?? null,
    brandId: r.brandId,
    campaignId: r.campaignId,
    title: r.title,
    caption: r.caption,
    notes: r.notes,
    referenceVideoId: r.referenceVideoId,
    referenceVideoType: r.referenceVideoType,
    referenceVideoSnapshot: r.referenceVideoSnapshot ?? null,
    assetCount: r._count?.assets ?? 0,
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
    createdAt: r.createdAt,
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
    return { available: [], claimed: [], delivered: [], lapsed: [], scope: meta };
  }

  const lapsedSince = new Date(now.getTime() - LAPSED_WINDOW_MS);

  const [available, claimed, delivered, lapsed] = await Promise.all([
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

  return {
    available: (available as unknown as Row[]).map((r) => toRow(r, editorUserId)),
    claimed: (claimed as unknown as Row[]).map((r) => toRow(r, editorUserId)),
    delivered: (delivered as unknown as Row[]).map((r) => toRow(r, editorUserId)),
    lapsed: (lapsed as unknown as Row[]).map((r) => toRow(r, editorUserId)),
    scope: meta,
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
