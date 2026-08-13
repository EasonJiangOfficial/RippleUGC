/**
 * lib/editor/deliveries.ts — THE `/auto-edit` PAGE'S BATCH-FOLDER GROUPING.
 *
 * Pure (no Prisma, no `next/*`) so it is one function, testable without a
 * database, and importable from both the page's data loader and its client
 * component — the same split `lib/editor/ingredients.ts` documents for the
 * submit predicate: one implementation, not two that can drift.
 *
 * ═══ THE GROUPING RULE ═════════════════════════════════════════════════════
 * A "batch" is `EditRequest.batchGroupId` — minted once per
 * `POST /api/posts/batch-plan` call that sends MORE THAN ONE video to the
 * editors (see that column's doc comment in schema.prisma). Every request with
 * a `null` batchGroupId — every composer Plan-path send, every slideout "Send
 * this to an editor", every single send from `/auto-edit` itself, and every
 * batch of exactly one — is bucketed into ONE flat "Singles" folder rather
 * than getting a folder of its own.
 *
 * ═══ WHY SINGLES ARE FLATTENED, NOT GIVEN ONE-ITEM FOLDERS ═════════════════
 * A folder exists to organise more than one thing. A creator who sends videos
 * to the editors one at a time from the slideout — which is most of them,
 * today — would otherwise see a wall of folders each holding exactly one
 * delivery: more chrome than the content it organises. Singles are instead the
 * one place on this page that behaves like a plain list, sorted the same way
 * (most recent first) as every batch folder.
 */

/** The minimum shape this module needs from a creator request row. Structural,
 *  not `CreatorRequestRow`, so a DTO with string dates satisfies it too. */
export interface GroupableDeliveryRequest {
  readonly id: string;
  readonly batchGroupId: string | null;
  readonly createdAt: string | Date;
}

export interface DeliveryFolder<T extends GroupableDeliveryRequest> {
  /** The `batchGroupId`, or the literal `"singles"` for the flat bucket. */
  readonly key: string;
  readonly kind: "batch" | "singles";
  /** Newest item first — the whole page reads newest-first, folders included. */
  readonly items: readonly T[];
  /** The newest item's `createdAt`, in ms — how folders themselves are ordered. */
  readonly newestAt: number;
}

/** The one bucket every batchGroupId-less request lands in. */
export const SINGLES_FOLDER_KEY = "singles";

function toMs(value: string | Date): number {
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

/**
 * Group requests into batch folders, newest folder first, newest item first
 * within each folder.
 *
 * A batch folder of ONE is possible in principle — a second request in the
 * same `batchGroupId` withdrawn or otherwise removed after the fact would
 * leave one behind — and is rendered as a batch folder anyway rather than
 * reclassified into Singles: the creator DID send it as part of a batch, and
 * that provenance is a fact about how it arrived, not about how many of its
 * siblings still exist.
 */
export function groupIntoDeliveryFolders<T extends GroupableDeliveryRequest>(
  rows: readonly T[],
): DeliveryFolder<T>[] {
  const byKey = new Map<string, T[]>();
  for (const row of rows) {
    const key = row.batchGroupId ?? SINGLES_FOLDER_KEY;
    const arr = byKey.get(key);
    if (arr) arr.push(row);
    else byKey.set(key, [row]);
  }

  const folders: DeliveryFolder<T>[] = [];
  for (const [key, items] of byKey) {
    const sorted = [...items].sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt));
    folders.push({
      key,
      kind: key === SINGLES_FOLDER_KEY ? "singles" : "batch",
      items: sorted,
      newestAt: toMs(sorted[0]!.createdAt),
    });
  }

  // Singles sort by recency like any other folder; batches are not pinned
  // above or below it — a batch sent last week and Singles updated an hour ago
  // should not force the creator to scroll past a stale folder to reach what
  // is actually new.
  folders.sort((a, b) => b.newestAt - a.newestAt);
  return folders;
}

/** A folder's display label. Batches are numbered by how many videos they
 *  carry rather than named, because nothing about a batch is nameable — no
 *  title, no reference, that is common to the group and not to one item. */
export function deliveryFolderLabel<T extends GroupableDeliveryRequest>(
  folder: DeliveryFolder<T>,
): string {
  if (folder.kind === "singles") return "Sent one at a time";
  const n = folder.items.length;
  return `Batch of ${n} video${n === 1 ? "" : "s"}`;
}
