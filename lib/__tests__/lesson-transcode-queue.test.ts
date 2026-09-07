/**
 * Lesson-transcode queue: the deterministic job id (idempotency layer two) and
 * the never-throws/bounded-wait enqueue contract.
 *
 * bullmq is mocked wholesale — this is about the id we mint and the promise
 * discipline around `add()`, not about Redis.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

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
  lessonTranscodeJobId,
} from "@/lib/queue";

const LESSON = "clesson000000000000000000";
const SOURCE =
  "community-courses/org_1/clesson000000000000000000/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.mp4";

beforeEach(() => {
  vi.clearAllMocks();
  mockAdd.mockResolvedValue({ id: "job" });
});

describe("lessonTranscodeJobId", () => {
  it("is deterministic for the same (lesson, source object) — N enqueues, one job", () => {
    expect(lessonTranscodeJobId(LESSON, SOURCE)).toBe(
      lessonTranscodeJobId(LESSON, SOURCE),
    );
  });

  it("changes when a NEW video is uploaded, so a re-upload is never wedged by the old job", () => {
    const other = SOURCE.replace("aaaaaaaa", "ffffffff");
    expect(lessonTranscodeJobId(LESSON, other)).not.toBe(
      lessonTranscodeJobId(LESSON, SOURCE),
    );
  });

  it("is namespaced per lesson", () => {
    expect(lessonTranscodeJobId("other-lesson", SOURCE)).not.toBe(
      lessonTranscodeJobId(LESSON, SOURCE),
    );
  });

  it("contains NO colon — bullmq >=5.58.7 rejects a custom id with one, which silently killed the VA warmup enqueues", () => {
    expect(lessonTranscodeJobId(LESSON, SOURCE)).not.toContain(":");
  });

  it("contains no path separator from the object key (the key is hashed, not embedded)", () => {
    const id = lessonTranscodeJobId(LESSON, SOURCE);
    expect(id).not.toContain("/");
    expect(id).toMatch(/^lesson-transcode-[\w-]+-[0-9a-f]{16}$/);
  });

  it("has NO time bucket — a retained failed job must stay deduped", () => {
    // Deliberately unlike videoMirrorJobId: re-attaching the SAME video that
    // already failed must NOT re-run an hour of x264 to fail identically. A
    // real re-upload (new key) is the escape hatch.
    const a = lessonTranscodeJobId(LESSON, SOURCE);
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2030-01-01T00:00:00Z"));
      expect(lessonTranscodeJobId(LESSON, SOURCE)).toBe(a);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("enqueueLessonTranscode", () => {
  it("adds the job under its deterministic id", async () => {
    const ok = await enqueueLessonTranscode({
      lessonId: LESSON,
      videoPath: SOURCE,
    });
    expect(ok).toBe(true);
    expect(mockAdd).toHaveBeenCalledWith(
      "lesson-transcode",
      { lessonId: LESSON, videoPath: SOURCE },
      { jobId: lessonTranscodeJobId(LESSON, SOURCE) },
    );
  });

  it("returns false instead of throwing when Redis rejects — a lesson save must not fail on a queue outage", async () => {
    mockAdd.mockRejectedValue(new Error("ECONNREFUSED"));
    await expect(
      enqueueLessonTranscode({ lessonId: LESSON, videoPath: SOURCE }),
    ).resolves.toBe(false);
  });

  it("returns false instead of throwing when add() throws synchronously", async () => {
    mockAdd.mockImplementation(() => {
      throw new Error("queue closed");
    });
    await expect(
      enqueueLessonTranscode({ lessonId: LESSON, videoPath: SOURCE }),
    ).resolves.toBe(false);
  });

  /* ── THE SILENT DROP ────────────────────────────────────────────────────
     An unreachable Redis does NOT reject: the producer connection leaves
     ioredis's offline queue enabled and sets no `maxRetriesPerRequest`, so
     `add()` stays PENDING across reconnect attempts and the `.catch` above
     never runs. The 1 s timer wins instead — and until this pair of tests
     existed that path resolved `false` with no log anywhere, while the DB
     could not tell you either (a dropped enqueue and a queued-but-unpicked
     job leave the row at exactly the same PENDING). The job vanished with no
     trace in the logs OR the database. Fixed for the two video-mirror
     enqueues first; this is the same defect in the lesson subsystem. */
  it("gives up rather than HANGING when Redis never answers", async () => {
    mockAdd.mockImplementation(() => new Promise(() => {}));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.useFakeTimers();
    try {
      const pending = enqueueLessonTranscode({
        lessonId: LESSON,
        videoPath: SOURCE,
      });
      // Nothing but the timeout can settle this — `add()` never will.
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(pending).resolves.toBe(false);
    } finally {
      vi.useRealTimers();
      warn.mockRestore();
    }
  });

  it("WARNS on the timeout path — an unconfirmed enqueue is never silent", async () => {
    mockAdd.mockImplementation(() => new Promise(() => {}));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.useFakeTimers();
    try {
      const pending = enqueueLessonTranscode({
        lessonId: LESSON,
        videoPath: SOURCE,
      });
      await vi.advanceTimersByTimeAsync(1_000);
      await pending;
    } finally {
      vi.useRealTimers();
    }

    const lines = warn.mock.calls.map((c) => c.join(" "));
    warn.mockRestore();
    // The message has to name the lesson, or it cannot be correlated to the
    // row that is stuck at PENDING.
    expect(lines.some((l) => l.includes("NOT CONFIRMED") && l.includes(LESSON))).toBe(
      true,
    );
  });

  it("a REJECTED enqueue and an UNCONFIRMED one are distinguishable in the logs", async () => {
    /* Both return `false`; only the log says which happened, and they are
       different operational events (Redis answered and refused vs Redis never
       answered). A guard that only checked "something was warned" would pass
       with one message for both. */
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    mockAdd.mockRejectedValue(new Error("ECONNREFUSED"));
    await enqueueLessonTranscode({ lessonId: LESSON, videoPath: SOURCE });
    const rejected = warn.mock.calls.map((c) => c.join(" "));

    warn.mockClear();
    mockAdd.mockImplementation(() => new Promise(() => {}));
    vi.useFakeTimers();
    try {
      const pending = enqueueLessonTranscode({ lessonId: LESSON, videoPath: SOURCE });
      await vi.advanceTimersByTimeAsync(1_000);
      await pending;
    } finally {
      vi.useRealTimers();
    }
    const unconfirmed = warn.mock.calls.map((c) => c.join(" "));
    warn.mockRestore();

    expect(rejected.some((l) => l.includes("enqueue failed"))).toBe(true);
    expect(rejected.some((l) => l.includes("NOT CONFIRMED"))).toBe(false);
    expect(unconfirmed.some((l) => l.includes("NOT CONFIRMED"))).toBe(true);
    expect(unconfirmed.some((l) => l.includes("enqueue failed"))).toBe(false);
  });
});
