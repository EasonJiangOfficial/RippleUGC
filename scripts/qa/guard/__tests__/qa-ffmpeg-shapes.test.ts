/**
 * The guard's ffmpeg allow-list is an EXACT-SHAPE list of the argv this tree
 * sends (FFMPEG_SHAPES in ../qa-preflight.cjs). This suite builds every one of
 * those argv from the REAL call-site code — the exported builders, and the
 * inline call sites (extract-audio, transcode-for-instagram) run with only
 * their exec and storage seams mocked — and asks the guard about each argv at
 * the moment the code would have spawned it. A call site that changes shape
 * fails here instead of being silently refused in a QA lane.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.QA_PREFLIGHT_NO_SIDE_EFFECTS = "1";
const require_ = createRequire(import.meta.url);
const guard = require_("../qa-preflight.cjs") as {
  ffmpegShape: (args: string[]) => string;
  FFMPEG_SHAPES: Record<string, unknown>;
};
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const FIXTURE = path.join(root, "scripts/qa/seed/fixtures/onboarding-step-stub.mp4");

const h = vi.hoisted(() => ({
  probe: { streams: [] as { codec_type: string; codec_name: string }[], format: { format_name: "mov,mp4,m4a,3gp,3g2,mj2", duration: "10" } },
  seen: [] as { args: string[]; verdict: string }[],
  shape: null as null | ((args: string[]) => string),
}));

vi.mock("@/lib/exec-file", () => ({
  execFileAsync: vi.fn(async (bin: string, args: string[]) => {
    if (/ffprobe$/.test(bin)) return { stdout: JSON.stringify(h.probe), stderr: "" };
    let verdict: string;
    try { verdict = h.shape!(args); } catch (e) { verdict = `REFUSED ${(e as Error).message}`; }
    h.seen.push({ args, verdict });
    return { stdout: "", stderr: "" };
  }),
}));
vi.mock("@/lib/storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/storage")>()),
  objectExists: vi.fn(async () => false),
  downloadToLocalFile: vi.fn(async (_key: string, local: string) => { fs.copyFileSync(FIXTURE, local); }),
  uploadLocalFile: vi.fn(async () => {}),
}));

import { buildFrameArgs, buildTileArgs, FRAME_FILE_PATTERN } from "@/lib/posts/filmstrip";
import { buildCoverCropArgs } from "@/lib/posts/cover-render";
import { buildLessonTranscodeArgs, buildLessonRemuxArgs, type LessonVideoProbe } from "@/lib/community/lesson-transcode";
import { extractAudio, splitAudio } from "@/lib/asr/extract-audio";
import { ensureInstagramCompatible } from "@/lib/posting/transcode-for-instagram";

let dir = "";
beforeAll(() => {
  h.shape = guard.ffmpegShape;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "qa-ffmpeg-shapes-"));
  fs.copyFileSync(FIXTURE, path.join(dir, "in.mp4"));
  return () => fs.rmSync(dir, { recursive: true, force: true });
});
const input = () => path.join(dir, "in.mp4");
const out = (name: string) => path.join(dir, name);

const lessonProbe = (over: Partial<LessonVideoProbe>): LessonVideoProbe => ({
  width: 1280, height: 720, fps: 30, videoCodec: "h264", audioCodec: "aac",
  containerFormats: ["mov"], bitRateBps: null, durationSec: 10, sizeBytes: 1, ...over,
});

describe("every real ffmpeg call site's argv is ALLOWED, and by the shape it belongs to", () => {
  it("filmstrip frame + tile, cover crop (exported builders)", () => {
    expect(guard.ffmpegShape(buildFrameArgs({ url: input(), atMs: 1234, tileWidth: 180, tileHeight: 320, outputPath: out("f-000.jpg") })))
      .toBe("filmstrip-frame");
    expect(guard.ffmpegShape(buildTileArgs({ inputPattern: path.join(dir, FRAME_FILE_PATTERN), frames: 20, outputPath: out("strip.jpg") })))
      .toBe("filmstrip-tile");
    expect(guard.ffmpegShape(buildCoverCropArgs({ url: input(), atMs: 0, rect: { left: 10, top: 20, width: 600, height: 900 }, outputPath: out("cover.jpg") })))
      .toBe("cover-crop");
  });

  it("lesson transcode in every conditional combination, and the lesson remux", () => {
    for (const probe of [
      lessonProbe({}),
      lessonProbe({ width: 3840, height: 2160 }),
      lessonProbe({ fps: 120 }),
      lessonProbe({ audioCodec: null }),
      lessonProbe({ width: 2160, height: 3840, fps: 60, audioCodec: null }),
    ]) {
      expect(guard.ffmpegShape(buildLessonTranscodeArgs(input(), out("lesson.web.mp4"), probe))).toBe("lesson-transcode");
    }
    expect(guard.ffmpegShape(buildLessonRemuxArgs(input(), out("lesson.web.mp4")))).toBe("lesson-remux");
  });

  it("extractAudio and splitAudio, run for real with only the exec seam mocked", async () => {
    h.seen.length = 0;
    await extractAudio(input(), out("audio.ogg"));
    await splitAudio(input(), dir, 1200);
    expect(h.seen.map((s) => s.verdict)).toEqual(["asr-extract", "asr-split"]);
  });

  it("ensureInstagramCompatible's remux and re-encode, run for real with exec + storage mocked", async () => {
    h.seen.length = 0;
    h.probe.streams = [{ codec_type: "video", codec_name: "h264" }, { codec_type: "audio", codec_name: "aac" }];
    await ensureInstagramCompatible("qa/shape-probe.mov");
    h.probe.streams = [{ codec_type: "video", codec_name: "prores" }, { codec_type: "audio", codec_name: "pcm_s16le" }];
    await ensureInstagramCompatible("qa/shape-probe.mov");
    expect(h.seen.map((s) => s.verdict)).toEqual(["instagram-remux", "instagram-reencode"]);
  });

  it("every shape in the allow-list is exercised by a call site above (no dead, widening entries)", () => {
    expect(Object.keys(guard.FFMPEG_SHAPES).sort()).toEqual([
      "asr-extract", "asr-split", "cover-crop", "filmstrip-frame", "filmstrip-tile",
      "instagram-reencode", "instagram-remux", "lesson-remux", "lesson-transcode",
    ]);
  });
});

describe("anything else is REFUSED before ffmpeg starts", () => {
  const frame = () => buildFrameArgs({ url: input(), atMs: 0, tileWidth: 180, tileHeight: 320, outputPath: out("f-000.jpg") });
  it.each([
    ["amovie, no-slash URL (verifier repro A)", () => ["-hide_banner", "-filter_complex", "amovie='http\\:127.0.0.1\\:41877/a.mp3'", "-f", "null", "-"]],
    ["named movie@x (verifier repro B2)", () => ["-hide_banner", "-filter_complex", "movie@x='http\\:127.0.0.1\\:41877/b2.mp4'", "-f", "null", "-"]],
    ["-filter_complex_script (verifier repro C)", () => ["-hide_banner", "-filter_complex_script", input(), "-f", "null", "-"]],
    ["-filter_script", () => ["-y", "-i", input(), "-filter_script", input(), out("x.mp4")]],
    ["-f lavfi", () => ["-y", "-f", "lavfi", "-i", input(), out("x.mp4")]],
    ["a no-slash URL input", () => ["-y", "-i", "http:127.0.0.1:41877/n.mp4", "-c", "copy", "-movflags", "+faststart", "-map_metadata", "-1", out("x.mp4")]],
    ["a tee output with a mid-argument scheme", () => ["-y", "-i", input(), "-c", "copy", "-movflags", "+faststart", "-map_metadata", "-1", "-f", "tee", "[f=mpegts]http\\:127.0.0.1\\:41877/t.ts"]],
    ["a unix: output", () => ["-y", "-i", input(), "-c", "copy", "-movflags", "+faststart", "-map_metadata", "-1", "unix\\:/tmp/qa.sock"]],
    ["an output outside the worktree and the temp dir", () => [...frame().slice(0, -1), path.join(os.homedir(), "qa-ffmpeg-out.jpg")]],
    ["an input outside the worktree and the temp dir", () => frame().map((a, i, all) => (all[i - 1] === "-i" ? "/etc/hosts" : a))],
    ["a relative output", () => [...frame().slice(0, -1), "f-000.jpg"]],
    ["a movie= filter in a real shape's -vf slot", () => frame().map((a, i, all) => (all[i - 1] === "-vf" ? "movie=/etc/hosts" : a))],
    ["an extra flag in a real shape", () => ["-attach", input(), ...frame()]],
    ["a symlinked input pointing outside the roots", () => {
      const link = out("escape.mp4");
      if (!fs.existsSync(link)) fs.symlinkSync("/etc/hosts", link);
      return frame().map((a, i, all) => (all[i - 1] === "-i" ? link : a));
    }],
  ])("%s", (_name, build) => {
    expect(() => guard.ffmpegShape(build())).toThrow(/qa-preflight: ffmpeg/);
  });
});
