/**
 * lib/editor/request-queue.ts — the marketplace pool READ MODEL.
 *
 * The EditRequest analogue of lib/editor/pool-queue.ts: two buckets, `available`
 * (anyone in scope may claim) and `claimed` (only your own).
 *
 * ═══ THE READ AND THE CLAIM SHARE ONE SCOPE PREDICATE ══════════════════════
 * Both use `editRequestScopeWhere` (lib/editor/scope.ts). That is deliberate and
 * load-bearing: if the read were broader than the claim, editors would see work
 * they cannot take; if it were narrower, a request would be claimable but
 * invisible. A `null` scope means "reaches nothing" and yields EMPTY buckets —
 * never an unfiltered query.
 *
 * ═══ FIELD WHITELIST ═══════════════════════════════════════════════════════
 * An explicit `select`, mirroring the pool-queue discipline, so a future column on
 * `EditRequest` cannot silently start leaking to editors. The creator's identity
 * is included (an editor must know whose video this is) but nothing about the
 * creator's plan, balance, or credits is — the marketplace must not expose one
 * user's billing state to another user.
 */
import { prisma } from "@/lib/prisma";
import {
  editRequestScopeWhere,
  resolveEditorScope,
} from "@/lib/editor/scope";
import { EDIT_REQUEST_STATUS } from "@/lib/editor/requests";

/** Cap each bucket, matching pool-queue's MAX_ROWS. */
export const MAX_REQUEST_ROWS = 200;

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
  claimedAt: Date | null;
  claimDeadlineAt: Date;
  deliveryDeadlineAt: Date | null;
  /** How many times this request has been abandoned and re-offered (Q14). */
  reclaimCount: number;
  createdAt: Date;
}

export interface EditorRequestQueue {
  available: EditorRequestRow[];
  claimed: EditorRequestRow[];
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
  claimedAt: true,
  claimDeadlineAt: true,
  deliveryDeadlineAt: true,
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
  claimedAt: Date | null;
  claimDeadlineAt: Date;
  deliveryDeadlineAt: Date | null;
  reclaimCount: number;
  createdAt: Date;
  creator?: { name: string | null } | null;
  _count?: { assets: number } | null;
};

function toRow(r: Row): EditorRequestRow {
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
    claimedAt: r.claimedAt,
    claimDeadlineAt: r.claimDeadlineAt,
    deliveryDeadlineAt: r.deliveryDeadlineAt,
    reclaimCount: r.reclaimCount,
    createdAt: r.createdAt,
  };
}

export async function getEditorRequestQueue(
  editorUserId: string,
  actingBrandId: string | null,
): Promise<EditorRequestQueue> {
  const scope = await resolveEditorScope(editorUserId, actingBrandId);
  const scopeWhere = editRequestScopeWhere(scope);
  const meta = {
    globalScope: scope.globalScope,
    active: scope.active,
    actingBrandId: scope.actingBrandId,
  };

  // Reaches nothing ⇒ EMPTY, never an unfiltered read.
  if (!scopeWhere) return { available: [], claimed: [], scope: meta };

  const [available, claimed] = await Promise.all([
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
  ]);

  return {
    available: (available as unknown as Row[]).map(toRow),
    claimed: (claimed as unknown as Row[]).map(toRow),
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
  return (rows as unknown as Row[]).map(toRow);
}
