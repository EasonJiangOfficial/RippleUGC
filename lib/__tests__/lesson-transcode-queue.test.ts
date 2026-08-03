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
});
