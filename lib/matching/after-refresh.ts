import { randomBytes } from "crypto";
import { matchQueue } from "@/lib/queue";

/** A fresh id avoids deduplication against any match that ran before the sync. */
export function freshMatchJobId(userId: string, now = Date.now()): string {
  return `match-refresh-${userId}-${now}-${randomBytes(4).toString("hex")}`;
}

/** Best effort: a queue failure must not discard the completed refresh. */
export async function enqueueFreshMatch(userId: string, name: string): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const id = freshMatchJobId(userId);
    const enqueued = await Promise.race([
      Promise.resolve(matchQueue.add(name, { userId }, { jobId: id })).then(() => true),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), 5000);
      }),
    ]);
    if (!enqueued) {
      console.error(`[after-refresh] match enqueue timed out after 5000ms for ${userId}`);
      return null;
    }
    return id;
  } catch (err) {
    console.error(`[after-refresh] match enqueue failed for ${userId}:`, err);
    return null;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Wait for terminal states, bounded by both the wait budget and request deadline. */
export async function awaitMatchJobs(
  jobIds: readonly string[],
  opts: { timeoutMs: number; deadline?: number; pollMs?: number; sleep?: (ms: number) => Promise<void> },
): Promise<{ completed: number; failed: number; pending: number }> {
  const pending = new Set(jobIds);
  let completed = 0;
  let failed = 0;
  const deadline = Math.min(Date.now() + opts.timeoutMs, opts.deadline ?? Infinity);
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  try {
    while (pending.size > 0 && Date.now() < deadline) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let timedOut: boolean;
      try {
        timedOut = await Promise.race([
          Promise.all([...pending].map(async (id) => {
            try {
              const job = await matchQueue.getJob(id);
              const state = job ? await job.getState() : "completed";
              if (state === "completed" || state === "failed") {
                pending.delete(id);
                if (state === "completed") completed++;
                else failed++;
              }
            } catch (err) {
              // A failed read leaves the job pending; a later poll may succeed.
              console.error(`[after-refresh] match state read failed for ${id}:`, err);
            }
          })).then(() => false),
          new Promise<true>((resolve) => {
            timer = setTimeout(() => resolve(true), Math.max(0, deadline - Date.now()));
          }),
        ]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
      if (timedOut) break;
      const remaining = deadline - Date.now();
      if (pending.size === 0 || remaining <= 0) break;
      await sleep(Math.min(opts.pollMs ?? 1000, remaining));
    }
  } catch (err) {
    console.error("[after-refresh] match wait failed:", err);
  }
  return { completed, failed, pending: pending.size };
}

/**
 * One match job's state, for a page that polls it after a refresh. A job the
 * queue already removed (removeOnComplete) is done, as in awaitMatchJobs; a
 * read error is pending. null: not this user's job (by its id or its data).
 */
export async function matchJobState(
  jobId: string,
  userId: string,
): Promise<"pending" | "done" | "failed" | null> {
  if (!jobId.startsWith(`match-refresh-${userId}-`)) return null;
  try {
    const job = await matchQueue.getJob(jobId);
    if (!job) return "done";
    if ((job.data as { userId?: unknown } | undefined)?.userId !== userId) return null;
    const state = await job.getState();
    return state === "completed" ? "done" : state === "failed" ? "failed" : "pending";
  } catch (err) {
    console.error(`[after-refresh] match state read failed for ${jobId}:`, err);
    return "pending";
  }
}
