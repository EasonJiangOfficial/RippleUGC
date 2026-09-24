/**
 * lib/editor/capacity.ts — THE EDITOR ACTIVE-JOB CAP, AND THE LOCK THAT MAKES
 * IT SAFE.
 *
 * Owner, 2026-09-23: "also only allow an editor to do 1 job at a time".
 *
 * ═══ WHY THIS IS ITS OWN LEAF MODULE ═══════════════════════════════════════
 * FOUR unrelated places need the number: the claim gate (lib/editor/requests.ts),
 * the board's capacity read (lib/editor/request-queue.ts), the notification and
 * email copy (lib/editor/notifications.ts), and the editor-job-notify worker
 * (worker/editor-job-notify.ts). `requests.ts` already imports `notifications.ts`,
 * so putting the constant there and importing it back would close a genuine
 * module cycle — and a cycle around a `const` is the kind that resolves to
 * `undefined` at import time in exactly one bundling configuration and nowhere
 * else. A leaf that imports nothing but Prisma cannot do that.
 *
 * lib-only + WORKER-SAFE: Prisma only. No next/*, no next-auth. The
 * editor-job-notify cron runs in the Railway worker.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

/** A Prisma client OR an interactive-transaction client. */
type PrismaOrTx = typeof prisma | Prisma.TransactionClient;

/**
 * THE ONE-JOB LIMIT LIVES HERE. Every gate, every read, every
 * sentence of copy imports this. A cap enforced with one literal and displayed
 * with another is a cap that silently stops agreeing with itself, and this repo
 * has been bitten by a client control being more permissive than its server.
 */
export const EDITOR_MAX_ACTIVE_CLAIMS = 1;

/**
 * ═══ WHAT "ACTIVE" MEANS, DERIVED FROM THE LIFECYCLE — NOT ASSUMED ═════════
 * ACTIVE means a CLAIMED EditRequest, a named IN_PROGRESS ScheduledPost, or a
 * legacy CLAIMED EditTask owned by the editor. Linked rows for one post count
 * once. Terminal rows do not occupy capacity.
 *
 *   AVAILABLE  — not theirs at all; the claim CAS keeps `editorUserId` NULL.
 *   CLAIMED    — ✅ theirs, unfinished, on the delivery clock
 *                (EDIT_REQUEST_DELIVERY_WINDOW_MS, 24h since 2026-08-15). This is the
 *                work the cap exists to bound.
 *   DELIVERED  — ❌ NOT counted. The editor is finished; the row is waiting on
 *                the CREATOR to put the cut on a post. Counting it would let a
 *                creator's inaction consume an editor's capacity.
 *
 *                A creator revision may return it to CLAIMED under the same
 *                editor lock, provided another distinct job does not occupy
 *                the slot.
 *   CANCELLED  — ❌ terminal, and the trap. `editorUserId` is deliberately
 *                RETAINED on a DELIVERY_TIMEOUT row to record who dropped it, so
 *                "count every row with my id on it" would permanently consume a
 *                slot for every job an editor ever lost. Filtering on `status`
 *                is what makes that impossible.
 *
 * ═══ NOT SCOPE-FILTERED, DELIBERATELY ══════════════════════════════════════
 * The pool READ is scope-filtered (`editRequestScopeWhere`); this count is not.
 * An editor's capacity is their own time — a job claimed while brand-scoped
 * still occupies them after an admin flips them global, and vice versa. Scoping
 * the count would let a scope change silently hand someone another job.
 *
 * That asymmetry is also why the board must render the SERVER's number rather
 * than `claimed.length`: the two legitimately differ, and the client-side tally
 * is the more permissive of the pair.
 */
export function activeClaimWhere(editorUserId: string): Prisma.EditRequestWhereInput {
  return { editorUserId, status: "CLAIMED" };
}

/**
 * How many jobs this editor is holding right now.
 *
 * Takes a client so the CLAIM path can count INSIDE its transaction (under the
 * advisory lock below) while the board's read uses the global client.
 */
export async function countActiveClaims(
  editorUserId: string,
  client: PrismaOrTx = prisma,
  excludeScheduledPostId?: string,
): Promise<number> {
  const keys = await activeJobKeys(editorUserId, client);
  if (excludeScheduledPostId) keys.delete(`post:${excludeScheduledPostId}`);
  return keys.size;
}

/** Server-side job identities, shared by capacity and same-post admission UI. */
export async function activeJobKeys(
  editorUserId: string,
  client: PrismaOrTx = prisma,
): Promise<Set<string>> {
  const [requests, posts, tasks] = await Promise.all([
    client.editRequest.findMany({
      where: activeClaimWhere(editorUserId),
      select: { id: true, scheduledPostId: true },
    }),
    client.scheduledPost.findMany({
      where: { editedByUserId: editorUserId, editorState: "IN_PROGRESS" },
      select: { id: true },
    }),
    client.editTask.findMany({
      where: { editorUserId, status: "CLAIMED" },
      select: { id: true, scheduledPostId: true },
    }),
  ]);
  // A named post can also have a marketplace request or a legacy EditTask.
  // These are representations of one job, so they occupy one slot together.
  const keys = new Set<string>();
  for (const request of requests) keys.add(request.scheduledPostId ? `post:${request.scheduledPostId}` : `request:${request.id}`);
  for (const post of posts) keys.add(`post:${post.id}`);
  for (const task of tasks) keys.add(`post:${task.scheduledPostId}`);
  return keys;
}

/**
 * ═══ THE LOCK. THE CAS ALONE CANNOT ENFORCE A CAP. ═════════════════════════
 *
 * The claim compare-and-set makes it impossible for TWO EDITORS to claim ONE
 * REQUEST. It says nothing about ONE EDITOR claiming TWO REQUESTS at the same
 * instant, and that is precisely the shape a cap must survive: two tabs, two
 * different rows, both `count` 5, both pass, the editor ends at 7.
 *
 * Row locking does not help — the two statements touch DIFFERENT rows and never
 * conflict — and under Postgres's default READ COMMITTED each `count` sees a
 * snapshot taken before the other transaction committed. So the count is taken
 * under a TRANSACTION-SCOPED ADVISORY LOCK KEYED ON THE EDITOR, acquired as the
 * FIRST statement of the claim transaction. Concurrent claims by the SAME editor
 * serialise behind it and the second re-reads a count that already includes the
 * first; claims by DIFFERENT editors hash to different keys and never block each
 * other, so a fast contended first-to-claim pool stays exactly that. The lock
 * releases at COMMIT/ROLLBACK, so a failed claim cannot strand it.
 *
 * Same idiom as `acquireVaSlotLockForCreator` (lib/ultra/schedule-context.ts) and
 * `restoreOnUpgrade` (lib/campaign-archive.ts). The key is NAMESPACED so it
 * cannot collide with the credit engine's per-account locks or the ULTRA
 * scheduler's per-VA locks, which share the same `hashtextextended` keyspace.
 *
 * ⚠️ A client without `$executeRaw` (the lighter unit mocks) SKIPS the lock,
 * matching both in-repo precedents. That is a TEST affordance, not a production
 * fallback: unlike the ULTRA slot picker, there is NO unique-index backstop
 * available for "at most N rows", so on real Postgres this lock is the only
 * thing between two concurrent claims and a seventh job. Do not delete it on the
 * theory that the count is enough — `lib/editor/__tests__/claim-cap.test.ts`
 * asserts it is taken, with this key, BEFORE the count.
 */
export function editorClaimLockKey(editorUserId: string): string {
  return `editor-active-claims:${editorUserId}`;
}

export async function acquireEditorClaimLock(
  tx: PrismaOrTx,
  editorUserId: string,
): Promise<void> {
  if (typeof (tx as { $executeRaw?: unknown }).$executeRaw !== "function") return;
  await (tx as { $executeRaw: (q: Prisma.Sql) => Promise<number> }).$executeRaw(
    Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${editorClaimLockKey(editorUserId)}, 0))`,
  );
}

/** The board / digest view of one editor's headroom. */
export interface EditorCapacity {
  readonly activeClaims: number;
  readonly maxActiveClaims: number;
  readonly atCapacity: boolean;
}

export function toCapacity(activeClaims: number): EditorCapacity {
  return {
    activeClaims,
    maxActiveClaims: EDITOR_MAX_ACTIVE_CLAIMS,
    // `>=`, not `===`: an editor can legitimately be OVER the cap after an admin
    // lowers the constant, and a strict equality check would quietly let them
    // claim a seventh.
    atCapacity: activeClaims >= EDITOR_MAX_ACTIVE_CLAIMS,
  };
}
