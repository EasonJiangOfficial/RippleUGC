/**
 * A SUCCESSFUL enqueue must not log an outage warning.
 *
 * ═══ THE BUG ═══════════════════════════════════════════════════════════════
 * Found by a Codex stop-time review, 2026-08-11, immediately after
 * `enqueueLessonTranscode` shipped to production in #1284.
 *
 * All three enqueue helpers raced `add()` against a 1s deadline and never
 * cleared the timer:
 *
 *     const timedOut = new Promise((resolve) => {
 *       setTimeout(() => { console.warn("NOT CONFIRMED ..."); resolve(false); }, 1000);
 *     });
 *     return await Promise.race([accepted, timedOut]);
 *
 * `Promise.race` settles the moment `accepted` resolves, but the pending
 * `setTimeout` still holds its callback. One second later it fired anyway and
 * logged "Redis unreachable or saturated" — for a job that had been accepted.
 * The late `resolve(false)` is harmless (the race is already settled); the
 * `console.warn` is not.
 *
 * ═══ WHY IT MATTERS MORE THAN A STRAY LOG LINE ═════════════════════════════
 * These NOT-CONFIRMED lines are the ONLY evidence of a silent drop. `.add()`
 * only rejects when Redis actively refuses; an unreachable Redis leaves the
 * promise pending forever, so nothing else anywhere records that a job vanished
 * — not the DB, not the caller, which ignores the boolean. The whole design
 * rests on that one warning meaning something.
 *
 * Firing it on every SUCCESS inverts it: the noise scales with healthy traffic,
 * so the line that means "a job may never reach a worker" is buried under
 * thousands that mean nothing, and everyone learns to filter it out. That is
 * strictly worse than not logging at all, because it looks like coverage.
 *
 * ═══ WHY REAL TIMERS ═══════════════════════════════════════════════════════
 * The bug lives in the interaction between an already-settled `Promise.race`
 * and a timer that outlives it. Fake timers let you assert the callback is
 * scheduled, but the actual question is whether it still RUNS after the race
 * resolves — so these wait past the real 1s deadline. Each test is bounded and
 * the suite pays ~1.2s per case, which is the honest price of testing a
 * wall-clock race rather than a mock of one.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockAdd = vi.hoisted(() => vi.fn());
vi.mock("bullmq", () => ({
  Queue: class {
    add = mockAdd;
  },
}));
vi.mock("@/lib/redis-connection", () => ({
  getQueuePrefix: () => "bull-test",
  getRedisConnection: () => ({}),
  getWorkerConnection: () => ({}),
}));

import {
  enqueueLessonTranscode,
  enqueueVideoMirror,
  enqueueVideoMirrorWarm,
} from "@/lib/queue";

/** The 1s deadline in lib/queue.ts, plus headroom for a slow CI box. */
const PAST_THE_DEADLINE_MS = 1_400;

const warnings: string[] = [];
let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  warnings.length = 0;
  warnSpy = vi
    .spyOn(console, "warn")
    .mockImplementation((...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    });
});

afterEach(() => {
  warnSpy.mockRestore();
});

const notConfirmed = () => warnings.filter((w) => w.includes("NOT CONFIRMED"));

const settle = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));

describe("a confirmed enqueue never reports an outage", () => {
  it("enqueueLessonTranscode: no NOT CONFIRMED warning after the deadline passes", async () => {
    mockAdd.mockResolvedValue({ id: "job" });

    const queued = await enqueueLessonTranscode({
      lessonId: "clesson000000000000000000",
      videoPath: "community-courses/org_1/lesson/video.mp4",
    });

    expect(queued).toBe(true);
    // The old code passed this line and then warned a second later.
    await settle(PAST_THE_DEADLINE_MS);
    expect(notConfirmed()).toEqual([]);
  });

  it("enqueueVideoMirror: same contract", async () => {
    mockAdd.mockResolvedValue({ id: "job" });

    const queued = await enqueueVideoMirror({
      videoId: "vid_1",
      source: "PUBLIC_CREATOR_VIDEO",
    });

    expect(queued).toBe(true);
    await settle(PAST_THE_DEADLINE_MS);
    expect(notConfirmed()).toEqual([]);
  });

  it("enqueueVideoMirrorWarm: same contract", async () => {
    mockAdd.mockResolvedValue({ id: "job" });

    const queued = await enqueueVideoMirrorWarm({
      videoId: "vid_2",
      source: "PUBLIC_CREATOR_VIDEO",
    });

    expect(queued).toBe(true);
    await settle(PAST_THE_DEADLINE_MS);
    expect(notConfirmed()).toEqual([]);
  });

  it("a REJECTED enqueue still warns, and still clears its timer", async () => {
    // Guard-the-guard from the other side: if the fix had been "delete the
    // timeout", every test above would pass while the silent-drop detection
    // this whole mechanism exists for was gone. A rejection must produce the
    // `enqueue failed` warning and NOT a NOT CONFIRMED one.
    mockAdd.mockRejectedValue(new Error("redis refused"));

    const queued = await enqueueLessonTranscode({
      lessonId: "clesson000000000000000000",
      videoPath: "community-courses/org_1/lesson/video.mp4",
    });

    expect(queued).toBe(false);
    expect(warnings.some((w) => w.includes("enqueue failed"))).toBe(true);
    await settle(PAST_THE_DEADLINE_MS);
    expect(notConfirmed()).toEqual([]);
  });

  it("an enqueue that never settles DOES warn — the detection still works", async () => {
    // The point of the deadline. `add()` hanging is exactly the unreachable
    // Redis case, and it must still be reported.
    mockAdd.mockReturnValue(new Promise(() => {}));

    const queued = await enqueueLessonTranscode({
      lessonId: "clesson000000000000000000",
      videoPath: "community-courses/org_1/lesson/video.mp4",
    });

    expect(queued).toBe(false);
    expect(notConfirmed()).toHaveLength(1);
  });
});
