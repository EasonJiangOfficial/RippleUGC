import type { Queue, Job } from "bullmq";
import { ageMetric, boundedRead } from "./runtime-collectors";
import type { RuntimeMetric } from "./runtime-state";

export type QueueObservation = Record<string, { firstSeen: number; signature: string }>;
const SAMPLE_SIZE = 100;
/** Reads only. Future delayed jobs never enter the ready-age measurement.
 * FIFO waiting head is oldest in queue order. Priority order is not age order,
 * so a priority set larger than our bounded scan produces an explicit unknown.
 * Rescheduled/retried waiting jobs expose no reliable ready timestamp in BullMQ;
 * use observed ready age (a labeled lower bound), never their old enqueue date.
 */
export async function collectQueuePressure(queue: Queue, now: number, previous: QueueObservation = {}): Promise<{ metric: RuntimeMetric; observation: QueueObservation }> {
  const id = `queue:${queue.name}`;
  const observation: QueueObservation = {};
  let lowerBound = false;
  const deadline = Date.now() + 10_000;
  const read = <T>(promise: Promise<T>) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) { void promise.catch(() => {}); throw new Error("queue sample budget exhausted"); }
    return boundedRead(promise, Math.min(3000, remaining));
  };
  try {
    const [waiting, prioritized, priorityCount, client] = await read(Promise.all([
      queue.getWaiting(0, 0), queue.getPrioritized(0, SAMPLE_SIZE - 1), queue.getPrioritizedCount(), queue.client,
    ]));
    if (priorityCount > SAMPLE_SIZE) return { metric: ageMetric(id, `${queue.name} ready age (priority scan limit reached)`, null, 5, 15), observation: previous };
    const delayed = await read(client.zrange(queue.toKey("delayed"), 0, 0, { WITHSCORES: true }));
    let age = 0;
    const inspect = async (job: Job, expected: string) => {
      if (await read(job.getState()) !== expected) return;
      const signature = `${job.timestamp}:${job.attemptsMade}:${job.opts.delay ?? 0}`;
      const old = previous[job.id!];
      const firstSeen = old?.signature === signature && old.firstSeen <= now ? old.firstSeen : now;
      observation[job.id!] = { firstSeen, signature };
      const delayedOrRetried = Boolean(job.opts.delay || job.attemptsMade || job.opts.lifo);
      lowerBound ||= delayedOrRetried;
      const readyAt = delayedOrRetried ? firstSeen : job.timestamp;
      if (Number.isFinite(readyAt)) age = Math.max(age, Math.max(0, now - readyAt) / 60_000);
    };
    for (const job of waiting) await inspect(job, "waiting");
    for (let start = 0; start < prioritized.length; start += 10) {
      await Promise.all(prioritized.slice(start, start + 10).map(job => inspect(job, "prioritized")));
    }
    if (delayed.length >= 2) {
      const dueAt = Math.floor(Number(delayed[1]) / 4096);
      if (!Number.isFinite(dueAt)) throw new Error("invalid delayed score");
      if (dueAt <= now) {
        const job = await read(queue.getJob(delayed[0]));
        // Re-read score after state lookup: changeDelay can move a job forward
        // while it remains 'delayed', so the earlier score is not authoritative.
        if (job && await read(job.getState()) === "delayed") {
          const score = await read(client.zscore(queue.toKey("delayed"), delayed[0]));
          const currentDue = score === null ? NaN : Math.floor(Number(score) / 4096);
          if (Number.isFinite(currentDue) && currentDue <= now) age = Math.max(age, (now - currentDue) / 60_000);
        }
      }
    }
    return { metric: ageMetric(id, `${queue.name} ready job age${lowerBound ? " (observed lower bound)" : ""}`, age, 5, 15, lowerBound), observation };
  } catch { return { metric: ageMetric(id, `${queue.name} ready job age`, null, 5, 15), observation: previous }; }
}
