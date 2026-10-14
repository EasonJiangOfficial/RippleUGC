/**
 * lib/asr/extract-audio.ts + the size/join helpers in lib/groq-transcription.ts.
 *
 * The owner: "for ripple transcriptor for longer vidoes it doesnt work". Groq
 * resets any upload over its 25 MB cap (measured: 31.9 MB and 92 MB mp4s), so
 * media over 24 MB is turned into mono 16 kHz opus first, split only if still
 * over 24 MB, and the pieces are joined with their durations summed.
 */
import { describe, it, expect, vi } from "vitest";

const h = vi.hoisted(() => ({ execFile: vi.fn(), readdir: vi.fn() }));
vi.mock("node:child_process", () => ({ execFile: h.execFile }));
vi.mock("node:fs/promises", async () => ({
  ...(await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")),
  readdir: h.readdir,
}));
vi.mock("@/lib/posting/transcode-for-instagram", () => ({
  getFfmpegBin: async () => "/bin/ffmpeg-test",
}));
import {
  ASR_DIRECT_UPLOAD_MAX_BYTES,
  EmptyTranscriptError,
  joinChunkTranscripts,
  needsAudioExtraction,
} from "@/lib/groq-transcription";
import {
  ASR_CHUNK_SEC,
  extractAudio,
  splitAudio,
  transcribeLargeMediaFile,
  type LargeMediaDeps,
} from "@/lib/asr/extract-audio";
import {
  transcribeFailureCopy,
  TRANSCRIBE_FAILURE_NO_AUDIO,
} from "@/lib/inspiration/transcribe-failure-copy";

const MB = 1024 * 1024;

describe("needsAudioExtraction — the upload decision", () => {
  it("uploads 24 MB and under as-is; extracts audio above it", () => {
    expect(ASR_DIRECT_UPLOAD_MAX_BYTES).toBe(24 * MB);
    expect(needsAudioExtraction(19.9 * MB)).toBe(false); // measured 200 OK
    expect(needsAudioExtraction(24 * MB)).toBe(false);
    expect(needsAudioExtraction(24 * MB + 1)).toBe(true);
    expect(needsAudioExtraction(31.9 * MB)).toBe(true); // measured: Groq reset
  });
});

describe("joinChunkTranscripts", () => {
  it("joins in order and sums durations", () => {
    expect(
      joinChunkTranscripts([
        { text: " first part. ", durationSec: 1200 },
        { text: "second part.", durationSec: 1200 },
        { text: "third.", durationSec: 61.5 },
      ]),
    ).toEqual({ text: "first part. second part. third.", durationSec: 2461.5 });
  });

  it("skips an empty piece but still counts its minutes", () => {
    expect(
      joinChunkTranscripts([
        { text: "talk", durationSec: 1200 },
        { text: "", durationSec: 1200 },
      ]),
    ).toEqual({ text: "talk", durationSec: 2400 });
  });

  it("never fabricates a duration: unknown pieces add nothing, all-unknown is null", () => {
    expect(
      joinChunkTranscripts([
        { text: "a", durationSec: null },
        { text: "b", durationSec: 30 },
      ]).durationSec,
    ).toBe(30);
    expect(joinChunkTranscripts([{ text: "a", durationSec: null }]).durationSec).toBeNull();
  });
});

describe("transcribeLargeMediaFile — extract, split only when needed, join", () => {
  function fakeDeps(audioBytes: number, chunks: string[] = []): LargeMediaDeps & {
    calls: string[];
  } {
    const calls: string[] = [];
    return {
      calls,
      extractAudio: vi.fn(async (input, output) => {
        calls.push(`extract ${input} -> ${output}`);
      }),
      splitAudio: vi.fn(async () => {
        calls.push("split");
        return chunks;
      }),
      sizeOf: vi.fn(async () => audioBytes),
      read: vi.fn(async (path) => new TextEncoder().encode(path).buffer as ArrayBuffer),
    };
  }
  const decode = (b: ArrayBuffer) => new TextDecoder().decode(b);

  it("audio under 24 MB: one upload of the extracted audio, no split", async () => {
    const deps = fakeDeps(3.8 * MB); // measured: 15.5 min -> 3.8 MB opus
    const transcribe = vi.fn(async (_audio: ArrayBuffer, _filename: string) => ({ text: "whole talk", durationSec: 927 }));

    const out = await transcribeLargeMediaFile("/w/download-1", "/w", transcribe, deps);

    expect(deps.calls).toEqual(["extract /w/download-1 -> /w/asr-audio.ogg"]);
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(decode(transcribe.mock.calls[0][0])).toBe("/w/asr-audio.ogg");
    expect(out).toEqual({ text: "whole talk", durationSec: 927 });
  });

  it("audio still over 24 MB: split, transcribe pieces IN ORDER, join, sum durations", async () => {
    const deps = fakeDeps(30 * MB, ["/w/asr-chunk-000.ogg", "/w/asr-chunk-001.ogg"]);
    const transcribe = vi.fn(async (audio: ArrayBuffer) =>
      decode(audio).endsWith("000.ogg")
        ? { text: "part one.", durationSec: 1200 }
        : { text: "part two.", durationSec: 845 },
    );

    const out = await transcribeLargeMediaFile("/w/in", "/w", transcribe, deps);

    expect(deps.calls).toEqual(["extract /w/in -> /w/asr-audio.ogg", "split"]);
    expect(transcribe.mock.calls.map((c) => decode(c[0]))).toEqual([
      "/w/asr-chunk-000.ogg",
      "/w/asr-chunk-001.ogg",
    ]);
    expect(out).toEqual({ text: "part one. part two.", durationSec: 2045 });
  });

  it("a silent piece is skipped; all pieces silent throws EmptyTranscriptError with the summed minutes", async () => {
    const deps = fakeDeps(30 * MB, ["/w/a", "/w/b"]);
    const someSilent = vi
      .fn()
      .mockRejectedValueOnce(new EmptyTranscriptError(1200))
      .mockResolvedValueOnce({ text: "spoken", durationSec: 300 });
    await expect(
      transcribeLargeMediaFile("/w/in", "/w", someSilent, deps),
    ).resolves.toEqual({ text: "spoken", durationSec: 1500 });

    const allSilent = vi
      .fn()
      .mockRejectedValueOnce(new EmptyTranscriptError(1200))
      .mockRejectedValueOnce(new EmptyTranscriptError(300));
    await expect(
      transcribeLargeMediaFile("/w/in", "/w", allSilent, fakeDeps(30 * MB, ["/w/a", "/w/b"])),
    ).rejects.toMatchObject({ name: "EmptyTranscriptError", durationSec: 1500 });
  });

  it("a failure on piece N carries the seconds of the pieces before it (the caller books them)", async () => {
    const deps = fakeDeps(30 * MB, ["/w/a", "/w/b", "/w/c"]);
    const transcribe = vi
      .fn()
      .mockResolvedValueOnce({ text: "one", durationSec: 1200 })
      .mockResolvedValueOnce({ text: "two", durationSec: 1200 })
      .mockRejectedValueOnce(new Error("Transcription service error (500)"));
    await expect(transcribeLargeMediaFile("/w/in", "/w", transcribe, deps)).rejects.toMatchObject({
      message: "Transcription service error (500)",
      processedSec: 2400,
    });
  });

  it("any other Groq failure propagates (the caller releases its reservation)", async () => {
    const transcribe = vi.fn().mockRejectedValue(new Error("Transcription service error (500)"));
    await expect(
      transcribeLargeMediaFile("/w/in", "/w", transcribe, fakeDeps(MB)),
    ).rejects.toThrow("(500)");
  });
});

/**
 * The real binary is not spawned here: the sealed test lane refuses child
 * processes outside its toolchain allowlist. The real ffmpeg run (installer
 * build 4.4 and Homebrew 8.1) is the corpus measurement in the commit body;
 * these pin the argv and the error mapping that run relied on.
 */
describe("extractAudio / splitAudio — ffmpeg argv and errors", () => {
  it("extracts the first audio track only: no video, mono, 16 kHz, opus 32 kbps, ogg", async () => {
    h.execFile.mockImplementation((_bin, _args, _opts, cb) => cb(null, "", ""));
    await extractAudio("/w/in.mp4", "/w/asr-audio.ogg");
    const [bin, args] = h.execFile.mock.calls.at(-1)!;
    expect(bin).toBe("/bin/ffmpeg-test");
    expect(args).toEqual([
      "-nostdin", "-y", "-v", "error", "-i", "/w/in.mp4",
      "-vn", "-sn", "-dn", "-map", "0:a:0", "-ac", "1", "-ar", "16000",
      "-c:a", "libopus", "-b:a", "32k", "-vbr", "off", "-f", "ogg", "/w/asr-audio.ogg",
    ]);
  });

  it("a video with no sound fails with the 'no audio track' reason (shown as the no-sound copy)", async () => {
    h.execFile.mockImplementation((_bin, _args, _opts, cb) =>
      cb(Object.assign(new Error("Command failed"), {
        stderr: "Stream map '0:a:0' matches no streams.\nTo ignore this, add a trailing '?' to the map.",
      }), "", ""),
    );
    await expect(extractAudio("/w/in.mp4", "/w/a.ogg")).rejects.toThrow(/no audio track/i);
    expect(transcribeFailureCopy("The video has no audio track to transcribe")).toBe(
      TRANSCRIBE_FAILURE_NO_AUDIO,
    );
  });

  it("splits on 20-minute boundaries with stream copy and returns the pieces in order", async () => {
    h.execFile.mockImplementation((_bin, _args, _opts, cb) => cb(null, "", ""));
    h.readdir.mockResolvedValue(["asr-chunk-001.ogg", "asr-audio.ogg", "asr-chunk-000.ogg", "download-x"]);
    const pieces = await splitAudio("/w/asr-audio.ogg", "/w");
    const args = h.execFile.mock.calls.at(-1)![1] as string[];
    expect(args.slice(args.indexOf("-f"))).toEqual([
      "-f", "segment", "-segment_time", String(ASR_CHUNK_SEC), "-reset_timestamps", "1",
      "-c", "copy", "/w/asr-chunk-%03d.ogg",
    ]);
    expect(ASR_CHUNK_SEC).toBe(1200);
    expect(pieces).toEqual(["/w/asr-chunk-000.ogg", "/w/asr-chunk-001.ogg"]);
  });
});
