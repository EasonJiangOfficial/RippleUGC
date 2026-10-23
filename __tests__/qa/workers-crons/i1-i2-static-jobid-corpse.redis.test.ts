/**
 * workers-crons I1/I2 — the corpse class (lib/queue.ts:932 addWithoutCorpse is
 * applied to the two video-mirror queues ONLY). filmstrip (`filmstrip-<videoId>`,
 * removeOnFail 500) and transcribe (`transcribe-<videoId>`, attempts 2,
 * removeOnFail 200) keep a FAILED job under a STATIC id, so every later
 * enqueue for that video is a silent no-op: the route (app/api/videos/[id]/
 * filmstrip/route.ts) answers {status:'failed', reason:'render-failed'} forever
 * and POST /api/transcribe returns success and enqueues nothing.
 *
 * Real BullMQ against the LANE Redis, real queue objects from lib/queue.ts, a
 * local Worker that throws (the stalled-checker / ASR-500 shape). Expected: RED.
 */
import { afterAll, describe, expect, it } from "vitest";
import { Worker, type Job } from "bullmq";
import { readFileSync } from "node:fs";
import path from "node:path";
import { getRedisConnection, getQueuePrefix } from "@/lib/redis-connection";
import { enqueueFilmstrip, filmstripJobId, filmstripQueue, enqueueTranscription, transcribeJobId, transcribeQueue } from "@/lib/queue";

const RUN = `qa-corpse-${Date.now().toString(36)}`;
const workers: Worker[] = [];
afterAll(async () => {
  for (const w of workers) await w.close();
  for (const [q, id] of [[filmstripQueue, filmstripJobId(RUN)], [transcribeQueue, transcribeJobId(RUN)]] as const) {
    const j = await q.getJob(id); if (j) await j.remove().catch(() => {});
    await q.close();
  }
});

async function failIt(queueName: string, jobId: string, queue: typeof filmstripQueue, runs: { n: number }) {
  // The processor throws every time -> attempts exhausted -> retained FAILED job.
  const w = new Worker(queueName, async (_job: Job) => { runs.n += 1; throw new Error("qa forced render failure"); }, { connection: getRedisConnection(), prefix: getQueuePrefix(), concurrency: 1 });
  workers.push(w);
  const failed = new Promise<void>((resolve) => { w.on("failed", async (job) => { if (job?.id === jobId && (job.attemptsMade ?? 0) >= (job.opts.attempts ?? 1)) resolve(); }); });
  await failed;
  const job = await queue.getJob(jobId);
  expect(await job?.getState()).toBe("failed");
  return w;
}

describe("I1 filmstrip: a retained FAILED job under the static id kills every later enqueue", () => {
  it("re-enqueue after failure is a silent no-op; the route would answer render-failed forever", async () => {
    const runs = { n: 0 };
    const jobId = filmstripJobId(RUN);
    await enqueueFilmstrip(RUN);
    const w = await failIt("video-filmstrip", jobId, filmstripQueue, runs);
    const attempts = runs.n;
    await w.close();
    // The creator's picker polls again / a retry is attempted: same id, same corpse.
    await enqueueFilmstrip(RUN);
    await enqueueFilmstrip(RUN);
    const job = await filmstripQueue.getJob(jobId);
    const state = await job?.getState();
    const src = readFileSync(path.resolve(process.cwd(), "app/api/videos/[id]/filmstrip/route.ts"), "utf8");
    expect(src).toMatch(/state === "failed"[\s\S]*?status: "failed", reason: "render-failed"/);
    // Invariant: a re-enqueue after a terminal failure must produce runnable work.
    expect({ state, waiting: await filmstripQueue.getWaitingCount(), reran: runs.n > attempts }).toEqual({ state: "waiting", waiting: 1, reran: false });
  }, 60_000);
});

describe("I2 transcribe: attempts exhausted -> every later POST /api/transcribe is a no-op", () => {
  it("re-enqueue after the failed attempts does nothing until 200 newer failures evict it", async () => {
    const runs = { n: 0 };
    const jobId = transcribeJobId(RUN);
    await enqueueTranscription(RUN);
    const w = await failIt("transcribe-video", jobId, transcribeQueue, runs);
    const attempts = runs.n;
    expect(attempts).toBe(2);
    await w.close();
    await enqueueTranscription(RUN);
    const job = await transcribeQueue.getJob(jobId);
    expect({ state: await job?.getState(), waiting: await transcribeQueue.getWaitingCount() }).toEqual({ state: "waiting", waiting: 1 });
  }, 60_000);
});
