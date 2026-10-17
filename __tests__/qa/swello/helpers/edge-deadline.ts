/**
 * Fixtures for __tests__/qa/swello/edge-deadline.db.test.ts (the approval
 * deadline edge cases). The simulator and the seeds are the shared ones
 * (helpers/boosted-lifecycle.ts, read-only); this adds only what they lack:
 * Swello's ~5-minute GET cache, its 2-hour lock on DELETE, and a gate a
 * scripted answer can wait on.
 */
import { prisma as db } from "@/lib/prisma";
import { H, SwelloSim, swelloError, type Platform, type SimCall, type World } from "./boosted-lifecycle";

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

export class EdgeSwelloSim extends SwelloSim {
  private snapshot: { rows: unknown[]; until: number } | null = null;
  /** Swello locks a post 2h before its jittered time: DELETE answers 423 from then on. */
  enforceLock = false;

  /** Owner rule: GET /v1/posts is cached ~5 min. Freeze the feed as it is now
   * and serve that snapshot for `ms` (on Date, so a fake clock moves it). */
  cache(ms: number) {
    this.snapshot = { rows: JSON.parse(JSON.stringify([...this.foreign, ...this.posts])), until: Date.now() + ms };
  }

  defaultAnswer(call: SimCall): Response {
    if (call.method === "GET" && call.path === "/v1/posts" && this.snapshot && Date.now() < this.snapshot.until) {
      return json({ data: { object: "list", total: this.snapshot.rows.length, has_more: false, next_cursor: null, metrics_as_of: null, posts: this.snapshot.rows } });
    }
    if (call.method === "DELETE" && this.enforceLock) {
      const contentId = Number(call.path.split("/").pop());
      const rows = this.posts.filter(post => post.content_id === contentId);
      if (rows.some(post => Date.now() >= Date.parse(post.scheduled_for) - 2 * H)) return swelloError(423, "locked");
    }
    return super.defaultAnswer(call);
  }
}

/** A gate a scripted Swello answer waits on until `open()`. */
export function gate() {
  let open!: () => void;
  const wait = new Promise<void>(resolve => { open = resolve; });
  return { wait, open };
}

/** Keep only these platforms' targets on a seeded post (seedPost makes three),
 * before it is sent, so the post is charged for exactly those accounts. */
export async function keepTargets(world: World, pid: string, platforms: readonly Platform[]) {
  const drop = (Object.keys(world.accounts) as Platform[]).filter(platform => !platforms.includes(platform)).map(platform => world.accounts[platform].id);
  await db.postTarget.deleteMany({ where: { scheduledPostId: pid, connectedAccountId: { in: drop } } });
}

/** Journal drift on one post only: its first SCHEDULE row's hash no longer
 * matches its body, so every cancellation of it refuses INVALID_GROUP before
 * writing anything (the shared accounts and every sibling post stay valid). */
export async function breakJournal(pid: string) {
  const op = await db.swelloOperation.findFirstOrThrow({ where: { scheduledPostId: pid, action: "SCHEDULE" }, orderBy: { id: "asc" } });
  await db.swelloOperation.update({ where: { id: op.id }, data: { requestHash: "0".repeat(64) } });
}

/** This post's Swello content ids, as a path pattern for scripted DELETEs. */
export async function contentPath(pid: string) {
  const ops = await db.swelloOperation.findMany({ where: { scheduledPostId: pid, action: "SCHEDULE" }, select: { remoteContentId: true } });
  return new RegExp(`^/v1/schedule/(${ops.map(op => op.remoteContentId).join("|")})$`);
}

/** Every refund on this post's ledger, keyed by its idempotency key. */
export async function refundsByKey(userId: string, pid: string) {
  const rows = await db.creditLedgerEntry.findMany({ where: { userId, refType: "SCHEDULED_POST", refId: pid, type: "REFUND" }, select: { idempotencyKey: true, amountCredits: true } });
  return rows.map(row => ({ key: row.idempotencyKey, credits: Math.abs(row.amountCredits.toNumber()) }));
}
