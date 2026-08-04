/**
 * Lesson-video transcode JOB flow.
 *
 * Every effect is a fake. No ffmpeg runs, no S3 is touched, no multi-GB file is
 * encoded — the point is the decision flow: what gets adopted, what gets
 * discarded, what retries, and what can never happen (a lesson left unplayable).
 */
import { describe, it, expect, vi } from "vitest";
import {
  runLessonTranscodeJob,
  type LessonTranscodeDeps,
} from "@/lib/community/lesson-transcode-job";
import { lessonRenditionPath } from "@/lib/community/lesson-transcode";

const LESSON = "lesson_1";
const SOURCE = "community-courses/org_1/lesson_1/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.mp4";
const RENDITION = lessonRenditionPath(SOURCE);

/** ffprobe JSON for the owner's real 2.55 GB / 3600x2026 / 120fps lesson. */
const OVERSIZED_PROBE = {
  streams: [
    {
      codec_type: "video",
      codec_name: "h264",
      width: 3600,
      height: 2026,
      avg_frame_rate: "120/1",
    },
    { codec_type: "audio", codec_name: "aac" },
  ],
  format: {
    format_name: "mov,mp4,m4a,3gp,3g2,mj2",
    duration: "600",
    size: "2738000000",
  },
};

/** ffprobe JSON for a source that is already exactly what we would produce. */
const WEB_SANE_PROBE = {
  streams: [
    {
      codec_type: "video",
      codec_name: "h264",
      width: 1920,
      height: 1080,
      avg_frame_rate: "30/1",
    },
    { codec_type: "audio", codec_name: "aac" },
  ],
  format: {
    format_name: "mov,mp4,m4a,3gp,3g2,mj2",
    duration: "600",
    size: "220000000",
    bit_rate: "2900000",
  },
};

/** A faststart head: `ftyp` then `moov`. */
function faststartHead(): Buffer {
  const ftyp = Buffer.alloc(32);
  ftyp.writeUInt32BE(32, 0);
  ftyp.write("ftyp", 4, "latin1");
  const moov = Buffer.alloc(16);
  moov.writeUInt32BE(16, 0);
  moov.write("moov", 4, "latin1");
  return Buffer.concat([ftyp, moov]);
}

interface FakeState {
  videoPath: string | null;
  videoRenditionPath: string | null;
  videoTranscodeStatus: string | null;
}

function makeDeps(overrides: Partial<LessonTranscodeDeps> = {}, state?: FakeState) {
  const row: FakeState = state ?? {
    videoPath: SOURCE,
    videoRenditionPath: null,
    videoTranscodeStatus: "PENDING",
  };
  const deleted: string[] = [];
  const uploaded: string[] = [];
  const ffmpegRuns: string[][] = [];

  const deps: LessonTranscodeDeps = {
    readLesson: vi.fn(async () => ({ ...row }) as never),
    updateLessonIfVideoUnchanged: vi.fn(async (_id, expected, data) => {
      if (row.videoPath !== expected) return 0;
      Object.assign(row, data);
      return 1;
    }),
    downloadToLocalFile: vi.fn(async () => {}),
    uploadLocalFile: vi.fn(async (path: string) => {
      uploaded.push(path);
    }),
    deleteStorageObject: vi.fn(async (path: string) => {
      deleted.push(path);
    }),
    probe: vi.fn(async () => OVERSIZED_PROBE),
    runFfmpeg: vi.fn(async (args: string[]) => {
      ffmpegRuns.push(args);
    }),
    readHead: vi.fn(async () => faststartHead()),
    // 2.55 GB source → 226 MB rendition, the measured hand-encode ratio.
    fileSize: vi.fn(async (p: string) =>
      p.endsWith(".web.mp4") ? 226_000_000 : 2_738_000_000,
    ),
    isMediaDecodeFailure: vi.fn(() => false),
    ...overrides,
  };
  return { deps, row, deleted, uploaded, ffmpegRuns };
}

const ATTEMPT = { attemptsMade: 0, configuredAttempts: 2 };
const FINAL_ATTEMPT = { attemptsMade: 1, configuredAttempts: 2 };
const JOB = { lessonId: LESSON, videoPath: SOURCE };

describe("runLessonTranscodeJob · happy path", () => {
  it("transcodes an oversized source and adopts the rendition", async () => {
    const { deps, row, uploaded, ffmpegRuns } = makeDeps();
    const out = await runLessonTranscodeJob(JOB, ATTEMPT, deps);

    expect(out).toEqual({
      status: "ready",
      renditionPath: RENDITION,
      action: "transcode",
    });
    expect(uploaded).toEqual([RENDITION]);
    expect(row.videoRenditionPath).toBe(RENDITION);
    expect(row.videoTranscodeStatus).toBe("READY");
    expect(ffmpegRuns[0]).toContain("libx264");
  });

  it("marks RUNNING before the work, so a wedged job is visible in the DB", async () => {
    const seen: unknown[] = [];
    const { deps } = makeDeps({
      downloadToLocalFile: vi.fn(async () => {
        seen.push("download");
      }),
    });
    const orig = deps.updateLessonIfVideoUnchanged;
    deps.updateLessonIfVideoUnchanged = vi.fn(async (id, exp, data) => {
      seen.push(data.videoTranscodeStatus);
      return orig(id, exp, data);
    });
    await runLessonTranscodeJob(JOB, ATTEMPT, deps);
    expect(seen[0]).toBe("RUNNING");
    expect(seen[1]).toBe("download");
  });

  it("REMUXES (stream-copy) rather than re-encoding a compliant-but-moov-trailing mp4", async () => {
    const trailing = Buffer.alloc(16);
    trailing.writeUInt32BE(16, 0);
    trailing.write("mdat", 4, "latin1");
    const { deps, ffmpegRuns } = makeDeps({
      probe: vi.fn(async () => WEB_SANE_PROBE),
      readHead: vi.fn(async () => trailing),
      fileSize: vi.fn(async (p: string) =>
        p.endsWith(".web.mp4") ? 219_000_000 : 220_000_000,
      ),
    });
    const out = await runLessonTranscodeJob(JOB, ATTEMPT, deps);
    expect(out).toMatchObject({ status: "ready", action: "remux" });
    expect(ffmpegRuns[0]).toContain("copy");
    expect(ffmpegRuns[0]).not.toContain("libx264");
  });
});

describe("runLessonTranscodeJob · idempotency (must not transcode the same asset twice)", () => {
  it("discards immediately when a rendition already exists — no download, no ffmpeg", async () => {
    const { deps } = makeDeps(
      {},
      {
        videoPath: SOURCE,
        videoRenditionPath: RENDITION,
        videoTranscodeStatus: "READY",
      },
    );
    const out = await runLessonTranscodeJob(JOB, ATTEMPT, deps);
    expect(out.status).toBe("discarded");
    expect(deps.downloadToLocalFile).not.toHaveBeenCalled();
    expect(deps.runFfmpeg).not.toHaveBeenCalled();
  });

  it("discards when the lesson's video changed after enqueue — no wasted encode", async () => {
    const { deps } = makeDeps(
      {},
      {
        videoPath: "community-courses/org_1/lesson_1/different.mp4",
        videoRenditionPath: null,
        videoTranscodeStatus: "PENDING",
      },
    );
    const out = await runLessonTranscodeJob(JOB, ATTEMPT, deps);
    expect(out.status).toBe("discarded");
    expect(deps.runFfmpeg).not.toHaveBeenCalled();
  });

  it("discards when the lesson row is gone", async () => {
    const { deps } = makeDeps({ readLesson: vi.fn(async () => null) });
    const out = await runLessonTranscodeJob(JOB, ATTEMPT, deps);
    expect(out.status).toBe("discarded");
  });

  it("SKIPS an already-web-sane faststart source: no encode, no duplicate object", async () => {
    const { deps, row, uploaded } = makeDeps({
      probe: vi.fn(async () => WEB_SANE_PROBE),
    });
    const out = await runLessonTranscodeJob(JOB, ATTEMPT, deps);
    expect(out.status).toBe("skipped");
    expect(deps.runFfmpeg).not.toHaveBeenCalled();
    expect(uploaded).toEqual([]);
    expect(row.videoTranscodeStatus).toBe("SKIPPED");
    expect(row.videoRenditionPath).toBeNull();
  });
});

describe("runLessonTranscodeJob · the mid-encode video swap (wrong-footage guard)", () => {
  it("does NOT attach a rendition to a lesson whose video changed, and deletes the orphan", async () => {
    const { deps, row, deleted } = makeDeps({
      // The swap happens while ffmpeg runs.
      runFfmpeg: vi.fn(async () => {
        row.videoPath = "community-courses/org_1/lesson_1/replacement.mp4";
      }),
    });
    const out = await runLessonTranscodeJob(JOB, ATTEMPT, deps);
    expect(out.status).toBe("discarded");
    // The critical assertion: the student is NOT pointed at the old video's
    // rendition.
    expect(row.videoRenditionPath).toBeNull();
    expect(deleted).toEqual([RENDITION]);
  });
});

describe("runLessonTranscodeJob · failure never breaks playback", () => {
  it("treats an undecodable source as TERMINAL — records FAILED and does not throw", async () => {
    const { deps, row } = makeDeps({
      probe: vi.fn(async () => {
        throw new Error("moov atom not found");
      }),
      isMediaDecodeFailure: vi.fn(() => true),
    });
    const out = await runLessonTranscodeJob(JOB, ATTEMPT, deps);
    expect(out.status).toBe("failed");
    expect(row.videoTranscodeStatus).toBe("FAILED");
    // Playback still resolves to the ORIGINAL, because this stayed null.
    expect(row.videoRenditionPath).toBeNull();
    expect(deps.runFfmpeg).not.toHaveBeenCalled();
  });

  it("records FAILED (not a crash) for a file with no video stream", async () => {
    const { deps, row } = makeDeps({
      probe: vi.fn(async () => ({
        streams: [{ codec_type: "audio", codec_name: "aac" }],
        format: { format_name: "mov,mp4", duration: "10", size: "100" },
      })),
    });
    const out = await runLessonTranscodeJob(JOB, ATTEMPT, deps);
    expect(out.status).toBe("failed");
    expect(row.videoTranscodeStatus).toBe("FAILED");
    expect(row.videoRenditionPath).toBeNull();
  });

  it("RETHROWS an infra failure so BullMQ retries — and does not stamp FAILED early", async () => {
    const { deps, row } = makeDeps({
      downloadToLocalFile: vi.fn(async () => {
        throw new Error("S3 timeout");
      }),
    });
    await expect(runLessonTranscodeJob(JOB, ATTEMPT, deps)).rejects.toThrow(
      "S3 timeout",
    );
    expect(row.videoTranscodeStatus).toBe("RUNNING");
    expect(row.videoRenditionPath).toBeNull();
  });

  it("stamps FAILED on the FINAL attempt so a row cannot sit at RUNNING forever", async () => {
    const { deps, row } = makeDeps({
      downloadToLocalFile: vi.fn(async () => {
        throw new Error("S3 timeout");
      }),
    });
    await expect(
      runLessonTranscodeJob(JOB, FINAL_ATTEMPT, deps),
    ).rejects.toThrow("S3 timeout");
    expect(row.videoTranscodeStatus).toBe("FAILED");
    expect(row.videoRenditionPath).toBeNull();
  });

  it("never adopts a rendition that is not smaller than its source", async () => {
    const { deps, row } = makeDeps({
      fileSize: vi.fn(async (p: string) =>
        p.endsWith(".web.mp4") ? 3_000_000_000 : 2_738_000_000,
      ),
    });
    const out = await runLessonTranscodeJob(JOB, ATTEMPT, deps);
    expect(out.status).toBe("skipped");
    expect(row.videoRenditionPath).toBeNull();
    expect(row.videoTranscodeStatus).toBe("SKIPPED");
    expect(deps.uploadLocalFile).not.toHaveBeenCalled();
  });

  it("tolerates a failed head read by remuxing rather than aborting", async () => {
    const { deps } = makeDeps({
      probe: vi.fn(async () => WEB_SANE_PROBE),
      readHead: vi.fn(async () => {
        throw new Error("EIO");
      }),
      fileSize: vi.fn(async (p: string) =>
        p.endsWith(".web.mp4") ? 210_000_000 : 220_000_000,
      ),
    });
    const out = await runLessonTranscodeJob(JOB, ATTEMPT, deps);
    expect(out).toMatchObject({ status: "ready", action: "remux" });
  });
});
