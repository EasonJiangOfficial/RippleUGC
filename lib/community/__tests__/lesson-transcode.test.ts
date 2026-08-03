/**
 * Lesson-video transcoding — the pure decision core.
 *
 * Everything here runs against ffprobe JSON fixtures and hand-built MP4 box
 * headers. Nothing shells out to ffmpeg; the brief is explicit that the job's
 * decision logic is what gets exercised, not a real multi-GB encode.
 *
 * The headline fixture is `ownerLesson()` — the ACTUAL measured shape of the
 * owner's own course lesson (2.55 GB, 3600x2026, 120fps, ten minutes), which is
 * the case this whole feature exists for.
 */
import { describe, it, expect } from "vitest";
import {
  buildLessonRemuxArgs,
  buildLessonTranscodeArgs,
  FPS_TOLERANCE,
  lessonRenditionPath,
  LESSON_RENDITION_SUFFIX,
  longEdge,
  MAX_WEB_BITRATE_BPS,
  moovPosition,
  parseFrameRate,
  parseLessonVideoProbe,
  planLessonTranscode,
  resolveLessonVideoPlayback,
  shouldEnqueueLessonTranscode,
  TARGET_FPS,
  TARGET_LONG_EDGE,
} from "@/lib/community/lesson-transcode";

// ─── ffprobe fixtures ───────────────────────────────────────────────────────

function ffprobeJson(opts: {
  width?: number;
  height?: number;
  frameRate?: string;
  videoCodec?: string | null;
  audioCodec?: string | null;
  formatName?: string;
  bitRate?: string;
  duration?: string;
  size?: string;
}) {
  const streams: Array<Record<string, unknown>> = [];
  if (opts.videoCodec !== null) {
    streams.push({
      codec_type: "video",
      codec_name: opts.videoCodec ?? "h264",
      width: opts.width ?? 1920,
      height: opts.height ?? 1080,
      avg_frame_rate: opts.frameRate ?? "30/1",
      r_frame_rate: opts.frameRate ?? "30/1",
    });
  }
  if (opts.audioCodec !== null) {
    streams.push({ codec_type: "audio", codec_name: opts.audioCodec ?? "aac" });
  }
  return {
    streams,
    format: {
      format_name: opts.formatName ?? "mov,mp4,m4a,3gp,3g2,mj2",
      duration: opts.duration ?? "600.0",
      size: opts.size ?? "300000000",
      ...(opts.bitRate ? { bit_rate: opts.bitRate } : {}),
    },
  };
}

/**
 * The owner's real lesson, as measured: 2.55 GB / 3600x2026 / 120 fps / ~10 min
 * of talking-head screen recording. ~34 Mbps.
 */
function ownerLesson() {
  return ffprobeJson({
    width: 3600,
    height: 2026,
    frameRate: "120/1",
    duration: "600.0",
    size: "2738000000",
  });
}

// ─── MP4 box fixtures ───────────────────────────────────────────────────────

/** One top-level ISO-BMFF box header with `bodyBytes` of filler. */
function box(type: string, bodyBytes = 0): Buffer {
  const buf = Buffer.alloc(8 + bodyBytes);
  buf.writeUInt32BE(8 + bodyBytes, 0);
  buf.write(type, 4, "latin1");
  return buf;
}

/** A 64-bit-size box header (`size == 1`, largesize in the following 8 bytes). */
function largeBox(type: string, totalSize: number): Buffer {
  const buf = Buffer.alloc(16);
  buf.writeUInt32BE(1, 0);
  buf.write(type, 4, "latin1");
  buf.writeUInt32BE(0, 8);
  buf.writeUInt32BE(totalSize, 12);
  return buf;
}

describe("lessonRenditionPath", () => {
  it("swaps the extension for the rendition suffix, keeping the lesson's prefix", () => {
    expect(
      lessonRenditionPath(
        "community-courses/org_1/lesson_1/0f7a2b1c-1111-2222-3333-444455556666.mp4",
      ),
    ).toBe(
      `community-courses/org_1/lesson_1/0f7a2b1c-1111-2222-3333-444455556666${LESSON_RENDITION_SUFFIX}`,
    );
  });

  it("is pure and stable — the same source always names the same rendition (idempotency depends on it)", () => {
    const p = "community-courses/o/l/abc.mov";
    expect(lessonRenditionPath(p)).toBe(lessonRenditionPath(p));
  });

  it("handles an extension-less key without eating part of the path", () => {
    expect(lessonRenditionPath("community-courses/o/l/novideoext")).toBe(
      `community-courses/o/l/novideoext${LESSON_RENDITION_SUFFIX}`,
    );
  });

  it("does not mistake a dot in a DIRECTORY for the file extension", () => {
    expect(lessonRenditionPath("a.b/c/file")).toBe(
      `a.b/c/file${LESSON_RENDITION_SUFFIX}`,
    );
  });
});

describe("parseFrameRate", () => {
  it("parses integral and NTSC rationals", () => {
    expect(parseFrameRate("120/1")).toBe(120);
    expect(parseFrameRate("30000/1001")).toBeCloseTo(29.97, 2);
  });

  it("returns null for the unmeasurable forms ffprobe emits (never NaN/Infinity)", () => {
    expect(parseFrameRate("0/0")).toBeNull();
    expect(parseFrameRate("30/0")).toBeNull();
    expect(parseFrameRate(undefined)).toBeNull();
    expect(parseFrameRate(null)).toBeNull();
  });
});

describe("parseLessonVideoProbe", () => {
  it("projects the owner's real lesson", () => {
    const probe = parseLessonVideoProbe(ownerLesson());
    expect(probe.width).toBe(3600);
    expect(probe.height).toBe(2026);
    expect(probe.fps).toBe(120);
    expect(probe.videoCodec).toBe("h264");
    expect(probe.audioCodec).toBe("aac");
    expect(longEdge(probe)).toBe(3600);
    // No `bit_rate` in the fixture → derived from size*8/duration ≈ 36.5 Mbps.
    expect(probe.bitRateBps).toBeGreaterThan(30_000_000);
  });

  it("prefers a declared bit_rate over the derived one", () => {
    const probe = parseLessonVideoProbe(
      ffprobeJson({ bitRate: "1500000", size: "999999999", duration: "10" }),
    );
    expect(probe.bitRateBps).toBe(1_500_000);
  });

  it("reports a silent video as audioCodec null (not as an error)", () => {
    expect(parseLessonVideoProbe(ffprobeJson({ audioCodec: null })).audioCodec)
      .toBeNull();
  });

  it("survives garbage without throwing — a malformed probe must degrade, not crash", () => {
    for (const input of [null, undefined, {}, { streams: "nope" }, 42]) {
      const probe = parseLessonVideoProbe(input);
      expect(probe.videoCodec).toBeNull();
      expect(probe.fps).toBeNull();
    }
  });
});

describe("moovPosition", () => {
  it("detects a faststart layout (ftyp then moov)", () => {
    const head = Buffer.concat([box("ftyp", 24), box("moov", 400)]);
    expect(moovPosition(head)).toBe("leading");
  });

  it("detects the DEFAULT ffmpeg layout (mdat first) — the slow-start case", () => {
    const head = Buffer.concat([box("ftyp", 24), box("mdat", 64)]);
    expect(moovPosition(head)).toBe("trailing");
  });

  it("skips intervening free/wide boxes to reach the verdict", () => {
    const head = Buffer.concat([
      box("ftyp", 24),
      box("free", 128),
      box("wide", 8),
      box("moov", 32),
    ]);
    expect(moovPosition(head)).toBe("leading");
  });

  it("follows a 64-bit largesize box rather than mis-stepping into its body", () => {
    // A 64-bit `free` box of 200 bytes total, then moov.
    const head = Buffer.concat([
      box("ftyp", 24),
      largeBox("free", 200),
      Buffer.alloc(200 - 16),
      box("moov", 16),
    ]);
    expect(moovPosition(head)).toBe("leading");
  });

  it("reports unknown for a non-ISO-BMFF head and for a truncated one", () => {
    expect(moovPosition(Buffer.from("this is not an mp4 at all"))).toBe(
      "unknown",
    );
    expect(moovPosition(Buffer.alloc(4))).toBe("unknown");
  });

  it("terminates on a malformed box that claims a smaller-than-header size", () => {
    const bad = Buffer.alloc(16);
    bad.writeUInt32BE(2, 0); // size 2 — impossible
    bad.write("junk", 4, "latin1");
    expect(moovPosition(bad)).toBe("unknown");
  });
});

describe("planLessonTranscode", () => {
  const leading = { moov: "leading" as const };
  const trailing = { moov: "trailing" as const };

  it("TRANSCODES the owner's real lesson, and says why on every axis", () => {
    const plan = planLessonTranscode(
      parseLessonVideoProbe(ownerLesson()),
      leading,
    );
    expect(plan.action).toBe("transcode");
    expect(plan.reason).toContain("3600px");
    expect(plan.reason).toContain("120.00fps");
    expect(plan.reason).toContain("Mbps");
  });

  it("transcodes an over-tall PORTRAIT source — the long edge is what counts, not the width", () => {
    const plan = planLessonTranscode(
      parseLessonVideoProbe(ffprobeJson({ width: 1440, height: 2560 })),
      leading,
    );
    expect(plan.action).toBe("transcode");
    expect(plan.reason).toContain("2560px");
  });

  it("transcodes a non-h264 codec, an oversized bitrate, and non-aac audio", () => {
    expect(
      planLessonTranscode(
        parseLessonVideoProbe(ffprobeJson({ videoCodec: "hevc" })),
        leading,
      ).action,
    ).toBe("transcode");
    expect(
      planLessonTranscode(
        parseLessonVideoProbe(
          ffprobeJson({ bitRate: String(MAX_WEB_BITRATE_BPS + 1) }),
        ),
        leading,
      ).action,
    ).toBe("transcode");
    expect(
      planLessonTranscode(
        parseLessonVideoProbe(ffprobeJson({ audioCodec: "pcm_s16le" })),
        leading,
      ).action,
    ).toBe("transcode");
  });

  it("SKIPS an already-web-sane faststart mp4 — no encode, no duplicate object", () => {
    const plan = planLessonTranscode(
      parseLessonVideoProbe(ffprobeJson({ bitRate: "3000000" })),
      leading,
    );
    expect(plan.action).toBe("skip");
  });

  it("skips a SILENT web-sane mp4 (no audio stream is not a defect)", () => {
    const plan = planLessonTranscode(
      parseLessonVideoProbe(
        ffprobeJson({ audioCodec: null, bitRate: "3000000" }),
      ),
      leading,
    );
    expect(plan.action).toBe("skip");
  });

  it("does NOT re-encode 29.97fps — the NTSC rate is inside the tolerance", () => {
    const plan = planLessonTranscode(
      parseLessonVideoProbe(
        ffprobeJson({ frameRate: "30000/1001", bitRate: "3000000" }),
      ),
      leading,
    );
    expect(plan.action).toBe("skip");
    expect(TARGET_FPS + FPS_TOLERANCE).toBeGreaterThan(30);
  });

  it("REMUXES a compliant mp4 whose moov trails — cheap faststart fix, no decode", () => {
    const plan = planLessonTranscode(
      parseLessonVideoProbe(ffprobeJson({ bitRate: "3000000" })),
      trailing,
    );
    expect(plan.action).toBe("remux");
    expect(plan.reason).toContain("faststart");
  });

  it("REMUXES a compliant non-mp4 container (webm) into mp4", () => {
    const plan = planLessonTranscode(
      parseLessonVideoProbe(
        ffprobeJson({ formatName: "matroska,webm", bitRate: "3000000" }),
      ),
      leading,
    );
    expect(plan.action).toBe("remux");
  });

  it("remuxes when the moov position could not be determined (conservative direction)", () => {
    const plan = planLessonTranscode(
      parseLessonVideoProbe(ffprobeJson({ bitRate: "3000000" })),
      { moov: "unknown" },
    );
    expect(plan.action).toBe("remux");
  });

  it("returns UNPLAYABLE (terminal) when there is no video stream at all", () => {
    const plan = planLessonTranscode(
      parseLessonVideoProbe(ffprobeJson({ videoCodec: null })),
      leading,
    );
    expect(plan.action).toBe("unplayable");
  });
});

describe("buildLessonTranscodeArgs", () => {
  const OUT = "/tmp/out.web.mp4";
  const IN = "/tmp/in.mp4";

  it("always produces a faststart H.264/AAC mp4 at the target CRF", () => {
    const args = buildLessonTranscodeArgs(
      IN,
      OUT,
      parseLessonVideoProbe(ownerLesson()),
    );
    expect(args).toContain("-movflags");
    expect(args[args.indexOf("-movflags") + 1]).toBe("+faststart");
    expect(args).toContain("libx264");
    expect(args[args.indexOf("-crf") + 1]).toBe("23");
    expect(args[args.indexOf("-b:a") + 1]).toBe("128k");
    expect(args[args.length - 1]).toBe(OUT);
  });

  it("caps the LONG edge for the owner's 3600x2026 source", () => {
    const args = buildLessonTranscodeArgs(
      IN,
      OUT,
      parseLessonVideoProbe(ownerLesson()),
    );
    const vf = args[args.indexOf("-vf") + 1];
    expect(vf).toContain(String(TARGET_LONG_EDGE));
    // -2 on the free axis: yuv420p rejects odd dimensions outright.
    expect(vf).toContain("-2");
  });

  it("omits the scale filter for an already-small source — never UPSCALES", () => {
    const args = buildLessonTranscodeArgs(
      IN,
      OUT,
      parseLessonVideoProbe(
        ffprobeJson({ width: 1280, height: 720, videoCodec: "hevc" }),
      ),
    );
    expect(args).not.toContain("-vf");
  });

  it("forces 30fps only when the source is faster — a 24fps lesson is left alone", () => {
    const fast = buildLessonTranscodeArgs(
      IN,
      OUT,
      parseLessonVideoProbe(ownerLesson()),
    );
    expect(fast[fast.indexOf("-r") + 1]).toBe("30");

    const slow = buildLessonTranscodeArgs(
      IN,
      OUT,
      parseLessonVideoProbe(
        ffprobeJson({ frameRate: "24/1", videoCodec: "hevc" }),
      ),
    );
    expect(slow).not.toContain("-r");
  });

  it("uses -an for a silent source instead of an audio encoder that would fail the mapping", () => {
    const args = buildLessonTranscodeArgs(
      IN,
      OUT,
      parseLessonVideoProbe(
        ffprobeJson({ audioCodec: null, videoCodec: "hevc" }),
      ),
    );
    expect(args).toContain("-an");
    expect(args).not.toContain("-c:a");
  });

  it("bounds CPU with -threads 2 so it cannot starve the publish worker it shares", () => {
    const args = buildLessonTranscodeArgs(
      IN,
      OUT,
      parseLessonVideoProbe(ownerLesson()),
    );
    expect(args[args.indexOf("-threads") + 1]).toBe("2");
  });
});

describe("buildLessonRemuxArgs", () => {
  it("stream-copies (no decode) and moves the moov atom to the front", () => {
    const args = buildLessonRemuxArgs("/tmp/in.mov", "/tmp/out.web.mp4");
    expect(args[args.indexOf("-c") + 1]).toBe("copy");
    expect(args[args.indexOf("-movflags") + 1]).toBe("+faststart");
    expect(args).not.toContain("libx264");
  });
});

describe("resolveLessonVideoPlayback — the never-unplayable guarantee", () => {
  it("serves the rendition when one exists", () => {
    expect(
      resolveLessonVideoPlayback({
        videoPath: "orig.mp4",
        videoRenditionPath: "orig.web.mp4",
      }),
    ).toEqual({ path: "orig.web.mp4", source: "rendition" });
  });

  it("serves the ORIGINAL while a transcode is in flight — never a dead player", () => {
    expect(
      resolveLessonVideoPlayback({
        videoPath: "orig.mp4",
        videoRenditionPath: null,
      }),
    ).toEqual({ path: "orig.mp4", source: "original" });
  });

  it("serves the original for a lesson that predates the transcoder (column absent)", () => {
    expect(resolveLessonVideoPlayback({ videoPath: "orig.mp4" })).toEqual({
      path: "orig.mp4",
      source: "original",
    });
  });

  it("returns none only when the lesson genuinely has no video", () => {
    expect(
      resolveLessonVideoPlayback({ videoPath: null, videoRenditionPath: null }),
    ).toEqual({ path: null, source: "none" });
  });
});

describe("shouldEnqueueLessonTranscode — idempotency layer one", () => {
  it("enqueues when a NEW video is attached", () => {
    expect(
      shouldEnqueueLessonTranscode({
        nextVideoPath: "new.mp4",
        currentVideoPath: null,
      }),
    ).toBe(true);
    expect(
      shouldEnqueueLessonTranscode({
        nextVideoPath: "new.mp4",
        currentVideoPath: "old.mp4",
      }),
    ).toBe(true);
  });

  it("does NOT re-enqueue when the same video is re-sent (the double-transcode case)", () => {
    expect(
      shouldEnqueueLessonTranscode({
        nextVideoPath: "same.mp4",
        currentVideoPath: "same.mp4",
      }),
    ).toBe(false);
  });

  it("does not enqueue when the PATCH does not touch the video, or clears it", () => {
    expect(
      shouldEnqueueLessonTranscode({
        nextVideoPath: undefined,
        currentVideoPath: "old.mp4",
      }),
    ).toBe(false);
    expect(
      shouldEnqueueLessonTranscode({
        nextVideoPath: null,
        currentVideoPath: "old.mp4",
      }),
    ).toBe(false);
  });
});
