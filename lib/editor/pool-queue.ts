/**
 * lib/editor/pool-queue.ts — the read model for `/editor/queue` (Ultra Inc 6b).
 *
 * Two org-wide buckets for the acting editor's org (`brandId` from
 * requireEditor): the AVAILABLE pool (anyone may Uber-accept) and the editor's
 * own CLAIMED tasks. Org-wide by design — the Ultra pool is NOT scoped to
 * per-creator EditorAssignment (that's the non-Ultra path).
 *
 * MONEY-FREE by field whitelist: creator name, campaign/brand label, the RUGC
 * code, the script, the reference-video preview (the editor pairs clip↔script by
 * eyeballing it — the RAW clip itself lives only in the creator's Drive RAW
 * folder, never imported), and the persisted revision note. NO pay / tokens /
 * earnings — ever.
 */
import { prisma } from "@/lib/prisma";
import { EDIT_TASK_STATUS, rugcCode } from "@/lib/editor/pool";

/** Cap each bucket so a runaway roster can't build an unbounded response. */
const MAX_ROWS = 200;

export interface ReferenceVideoPreview {
  readonly title: string | null;
  readonly thumbnailUrl: string | null;
  readonly videoUrl: string | null;
  readonly platform: string | null;
}

export interface EditorPoolRow {
  readonly id: string;
  readonly scheduledPostId: string;
  readonly rugcCode: string;
  readonly status: string;
  readonly creator: { readonly id: string; readonly name: string | null };
  readonly campaign: {
    readonly id: string;
    readonly name: string;
    readonly brandName: string | null;
  } | null;
  readonly script: string | null;
  readonly caption: string | null;
  readonly referenceVideo: ReferenceVideoPreview | null;
  readonly revisionNote: string | null;
  readonly editRevisionCount: number;
  readonly claimedAt: string | null;
  readonly createdAt: string;
  /** ISO instant the creator's RAW footage was detected, or null if not yet.
   *  Drives the "Footage ready" badge + the footage-first sort of AVAILABLE. */
  readonly footageReadyAt: string | null;
  /** Deep-link to the editor's per-creator board (script + reference pairing). */
  readonly boardHref: string;
}

export interface EditorPoolQueue {
  readonly available: readonly EditorPoolRow[];
  readonly claimed: readonly EditorPoolRow[];
}

type RawTask = Awaited<ReturnType<typeof loadTasks>>[number];

function loadTasks(where: Record<string, unknown>) {
  return prisma.editTask.findMany({
    where,
    orderBy: { createdAt: "asc" },
    take: MAX_ROWS,
    select: {
      id: true,
      scheduledPostId: true,
      status: true,
      revisionNote: true,
      editRevisionCount: true,
      claimedAt: true,
      createdAt: true,
      footageReadyAt: true,
      creator: { select: { id: true, name: true } },
      campaign: {
        select: { id: true, name: true, brand: { select: { name: true } } },
      },
      scheduledPost: {
        select: {
          script: true,
          description: true,
          referenceVideoSnapshot: true,
        },
      },
    },
  });
}

function readReference(snapshot: unknown): ReferenceVideoPreview | null {
  if (typeof snapshot !== "object" || snapshot === null) return null;
  const s = snapshot as Record<string, unknown>;
  const str = (v: unknown): string | null =>
    typeof v === "string" && v.length > 0 ? v : null;
  const preview: ReferenceVideoPreview = {
    title: str(s.title),
    thumbnailUrl: str(s.thumbnailUrl),
    videoUrl: str(s.videoUrl),
    platform: str(s.platform),
  };
  if (!preview.title && !preview.thumbnailUrl && !preview.videoUrl) return null;
  return preview;
}

function toRow(task: RawTask): EditorPoolRow {
  return {
    id: task.id,
    scheduledPostId: task.scheduledPostId,
    rugcCode: rugcCode(task.scheduledPostId),
    status: task.status,
    creator: { id: task.creator.id, name: task.creator.name },
    campaign: task.campaign
      ? {
          id: task.campaign.id,
          name: task.campaign.name,
          brandName: task.campaign.brand?.name ?? null,
        }
      : null,
    script: task.scheduledPost.script,
    caption: task.scheduledPost.description,
    referenceVideo: readReference(task.scheduledPost.referenceVideoSnapshot),
    revisionNote: task.revisionNote,
    editRevisionCount: task.editRevisionCount,
    claimedAt: task.claimedAt ? task.claimedAt.toISOString() : null,
    createdAt: task.createdAt.toISOString(),
    footageReadyAt: task.footageReadyAt ? task.footageReadyAt.toISOString() : null,
    boardHref: `/editor/${task.creator.id}`,
  };
}

/**
 * Sort the AVAILABLE pool so tasks whose RAW footage has ARRIVED float to the
 * top — an editor claiming from the top is claiming work they can start now,
 * not a task still waiting on filming. Footage-ready rows first (oldest footage
 * first, so nothing starves), then the rest in their existing createdAt order.
 * A stable, deterministic key — never randomised.
 */
function sortFootageReadyFirst(rows: readonly EditorPoolRow[]): EditorPoolRow[] {
  return [...rows].sort((a, b) => {
    const aReady = a.footageReadyAt !== null;
    const bReady = b.footageReadyAt !== null;
    if (aReady !== bReady) return aReady ? -1 : 1;
    if (aReady && bReady) {
      // Both ready → earliest footage first (a.footageReadyAt/b are non-null here).
      const diff =
        Date.parse(a.footageReadyAt as string) -
        Date.parse(b.footageReadyAt as string);
      if (diff !== 0) return diff;
    }
    // Tie-break (and the not-ready bucket): preserve createdAt-ascending order.
    return Date.parse(a.createdAt) - Date.parse(b.createdAt);
  });
}

/**
 * Build the two-bucket pool queue for an editor across EVERY seat they hold
 * (platform pool + brand + community — see requireEditor). An empty `brandIds`
 * (should never happen post-requireEditor) yields empty buckets.
 *
 * MERGED VIEW, not a switcher: the two buckets are the union over seats. An
 * editor with a platform seat and a brand seat sees one pool, which is the
 * whole point of multi-seat — the old single-org resolution made the second
 * seat's work invisible and unclaimable.
 */
export async function getEditorPoolQueue(
  editorUserId: string,
  brandIds: readonly string[],
): Promise<EditorPoolQueue> {
  if (brandIds.length === 0) return { available: [], claimed: [] };
  // DEFENSE-IN-DEPTH (round-b S1 d): require the task's creator to STILL hold a
  // membership in the acting org. EditTask.brandId is denormalized at mint and is
  // reconciled on an org move/removal, but this live predicate is the standing
  // net: a task whose creator has since left the org (a moved creator, a race
  // against the reconciliation tx, a stale row) never surfaces in the pool read,
  // so it can't be listed OR selected for accept. Mirrors the double-scope
  // resolveVaCreatorIds uses for the VA runsheet.
  //
  // PER-SEAT pairing, NOT a flat `brandId: { in: brandIds }`. Each disjunct
  // keeps the task's org and the creator's membership pinned to the SAME seat,
  // so a task in org A can never be surfaced by a creator who is a member of
  // org B. A flat `in` would silently widen this fence into a cross-org leak.
  const seatScope = {
    OR: brandIds.map((seatBrandId) => ({
      brandId: seatBrandId,
      creator: { creatorMemberships: { some: { brandId: seatBrandId } } },
    })),
  };
  const [available, claimed] = await Promise.all([
    loadTasks({ ...seatScope, status: EDIT_TASK_STATUS.AVAILABLE }),
    // Claimed bucket is scoped by BOTH the seat set AND editorUserId: an editor
    // never sees tasks their own id holds in an org they hold no seat in
    // (creator/script/caption/revision-note cross-org leak).
    loadTasks({
      ...seatScope,
      editorUserId,
      status: EDIT_TASK_STATUS.CLAIMED,
    }),
  ]);
  return {
    // Footage-ready AVAILABLE tasks first (see sortFootageReadyFirst). The
    // CLAIMED bucket keeps its createdAt order — an editor's own board, not a
    // claim queue, so footage-first sorting there would only reshuffle noise.
    available: sortFootageReadyFirst(available.map(toRow)),
    claimed: claimed.map(toRow),
  };
}
