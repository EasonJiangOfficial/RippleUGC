/**
 * Tests for the Instagram-compliance transcoder. We mock ffprobe + ffmpeg
 * + S3 helpers; the goal is to pin the *decision logic*:
 *
 *   - Already-compliant MP4 (h264 + aac) → no transcode, original path used
 *   - Cached .compat.mp4 already in S3 → skip download/transcode, reuse cache
 *   - .MOV with h264/aac → stream-copy remux (action=remuxed, ZERO loss)
 *   - .MP4 with prores/dnxhd → re-encode (action=re-encoded)
 *   - .MP4 with unsupported audio (PCM) → re-encode
 *   - Silent video (no audio stream) → still compliant if video codec OK
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockExecFile = vi.fn();
vi.mock("node:child_process", () => ({
  execFile: (
    cmd: string,
    args: string[],
    opts: unknown,
    cb: (err: Error | null, result: { stdout: string; stderr: string }) => void,
  ) => mockExecFile(cmd, args, opts, cb),
}));

vi.mock("node:util", async () => {
  const actual =
    await vi.importActual<typeof import("node:util")>("node:util");
  return {
    ...actual,
    promisify: (fn: unknown) => {
      // Return a function that calls our mock and returns a promise
      return (...args: unknown[]) =>
        new Promise((resolve, reject) => {
          mockExecFile(...args, (err: Error | null, result: unknown) => {
            if (err) reject(err);
            else resolve(result);
          });
        });
    },
  };
});

const mockObjectExists = vi.fn();
const mockDownloadToLocalFile = vi.fn();
const mockUploadLocalFile = vi.fn();
// `instagramCompatPath` is deliberately NOT stubbed: it is the pure key
// derivation the delete paths also import, and the whole point of moving it
// into lib/storage.ts is that one rule names the cache key for writer and
// deleter alike. Stubbing it here would let the two drift again.
vi.mock("@/lib/storage", async (importOriginal) => ({
  instagramCompatPath: (await importOriginal<typeof import("@/lib/storage")>())
    .instagramCompatPath,
  objectExists: (...args: unknown[]) => mockObjectExists(...args),
  downloadToLocalFile: (...args: unknown[]) => mockDownloadToLocalFile(...args),
  uploadLocalFile: (...args: unknown[]) => mockUploadLocalFile(...args),
}));

vi.mock("node:fs", () => ({
  promises: {
    unlink: vi.fn().mockResolvedValue(undefined),
    readFile: vi.fn().mockResolvedValue(Buffer.from("")),
  },
}));

import {
  ensureInstagramCompatible,
  VideoDecodeError,
} from "../transcode-for-instagram";

function makeFfprobeOutput(
  videoCodec: string | null,
  audioCodec: string | null,
  containerFormat = "mp4",
): { stdout: string; stderr: string } {
  const streams: Array<{ codec_type: string; codec_name: string }> = [];
  if (videoCodec) streams.push({ codec_type: "video", codec_name: videoCodec });
  if (audioCodec) streams.push({ codec_type: "audio", codec_name: audioCodec });
  return {
    stdout: JSON.stringify({
      streams,
      format: { format_name: containerFormat },
    }),
    stderr: "",
  };
}

describe("ensureInstagramCompatible", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockObjectExists.mockResolvedValue(false);
    mockDownloadToLocalFile.mockResolvedValue(undefined);
    mockUploadLocalFile.mockResolvedValue(undefined);
  });

  it("returns original path for already-compliant MP4 (h264+aac)", async () => {
    mockExecFile.mockImplementationOnce((_c, _a, _o, cb) =>
      cb(null, makeFfprobeOutput("h264", "aac")),
    );

    const result = await ensureInstagramCompatible("user-123/video.mp4");

    expect(result.action).toBe("skipped");
    expect(result.storagePath).toBe("user-123/video.mp4");
    expect(mockUploadLocalFile).not.toHaveBeenCalled();
  });

  it("returns cached compat path when .compat.mp4 already exists in S3", async () => {
    mockObjectExists.mockResolvedValueOnce(true);

    const result = await ensureInstagramCompatible("user-123/video.mov");

    expect(result.action).toBe("skipped");
    expect(result.storagePath).toBe("user-123/video.compat.mp4");
    expect(mockDownloadToLocalFile).not.toHaveBeenCalled();
    expect(mockExecFile).not.toHaveBeenCalled();
  });

  it("stream-copy remuxes .MOV with h264+aac (zero quality loss)", async () => {
    mockExecFile
      .mockImplementationOnce((_c, _a, _o, cb) =>
        cb(null, makeFfprobeOutput("h264", "aac", "mov")),
      )
      .mockImplementationOnce((..._args) => {
        const cb = _args[_args.length - 1] as (err: Error | null, result: unknown) => void;
        const args = _args[1] as string[];
        // Verify ffmpeg was called with -c copy (stream copy = no re-encode)
        expect(args).toContain("-c");
        expect(args).toContain("copy");
        expect(args).toContain("-movflags");
        expect(args).toContain("+faststart");
        cb(null, { stdout: "", stderr: "" });
      });

    const result = await ensureInstagramCompatible("user-123/video.mov");

    expect(result.action).toBe("remuxed");
    expect(result.storagePath).toBe("user-123/video.compat.mp4");
    expect(mockUploadLocalFile).toHaveBeenCalledTimes(1);
    expect(mockUploadLocalFile).toHaveBeenCalledWith(
      "user-123/video.compat.mp4",
      expect.any(String),
      "video/mp4",
    );
  });

  it("stream-copy remuxes .MOV with hevc+aac (HEVC is also supported)", async () => {
    mockExecFile
      .mockImplementationOnce((_c, _a, _o, cb) =>
        cb(null, makeFfprobeOutput("hevc", "aac", "mov")),
      )
      .mockImplementationOnce((..._args) => {
        const cb = _args[_args.length - 1] as (err: Error | null, result: unknown) => void;
        const args = _args[1] as string[];
        expect(args).toContain("copy");
        cb(null, { stdout: "", stderr: "" });
      });

    const result = await ensureInstagramCompatible("user-123/clip.mov");

    expect(result.action).toBe("remuxed");
  });

  it("re-encodes ProRes (libx264 + CRF 17 = visually lossless)", async () => {
    mockExecFile
      .mockImplementationOnce((_c, _a, _o, cb) =>
        cb(null, makeFfprobeOutput("prores", "pcm_s16le", "mov")),
      )
      .mockImplementationOnce((..._args) => {
        const cb = _args[_args.length - 1] as (err: Error | null, result: unknown) => void;
        const args = _args[1] as string[];
        // Re-encode path uses libx264, CRF 17, AAC
        expect(args).toContain("-c:v");
        expect(args).toContain("libx264");
        expect(args).toContain("-crf");
        expect(args).toContain("17");
        expect(args).toContain("-c:a");
        expect(args).toContain("aac");
        // 4:2:0 chroma (IG requirement)
        expect(args).toContain("-pix_fmt");
        expect(args).toContain("yuv420p");
        // faststart for streaming
        expect(args).toContain("+faststart");
        cb(null, { stdout: "", stderr: "" });
      });

    const result = await ensureInstagramCompatible("user-123/master.mov");

    expect(result.action).toBe("re-encoded");
    expect(result.storagePath).toBe("user-123/master.compat.mp4");
  });

  it("re-encodes when audio codec is unsupported (e.g. PCM)", async () => {
    mockExecFile
      .mockImplementationOnce((_c, _a, _o, cb) =>
        cb(null, makeFfprobeOutput("h264", "pcm_s16le")),
      )
      .mockImplementationOnce((..._args) => {
        const cb = _args[_args.length - 1] as (err: Error | null, result: unknown) => void;
        const args = _args[1] as string[];
        expect(args).toContain("libx264");
        cb(null, { stdout: "", stderr: "" });
      });

    const result = await ensureInstagramCompatible("user-123/wav-audio.mp4");
    expect(result.action).toBe("re-encoded");
  });

  it("treats silent video (no audio stream) as compliant when MP4 + h264", async () => {
    mockExecFile.mockImplementationOnce((_c, _a, _o, cb) =>
      cb(null, makeFfprobeOutput("h264", null)),
    );

    const result = await ensureInstagramCompatible("user-123/silent.mp4");

    expect(result.action).toBe("skipped");
    expect(result.storagePath).toBe("user-123/silent.mp4");
  });

  it("stream-copies a .MOV with no audio (silent video)", async () => {
    mockExecFile
      .mockImplementationOnce((_c, _a, _o, cb) =>
        cb(null, makeFfprobeOutput("h264", null, "mov")),
      )
      .mockImplementationOnce((..._args) => {
        const cb = _args[_args.length - 1] as (err: Error | null, result: unknown) => void;
        const args = _args[1] as string[];
        expect(args).toContain("copy");
        cb(null, { stdout: "", stderr: "" });
      });

    const result = await ensureInstagramCompatible("user-123/silent.mov");
    expect(result.action).toBe("remuxed");
  });

  it("compat path keeps the user prefix (no path traversal)", async () => {
    mockExecFile
      .mockImplementationOnce((_c, _a, _o, cb) =>
        cb(null, makeFfprobeOutput("h264", "aac", "mov")),
      )
      .mockImplementationOnce((..._args) => {
        const cb = _args[_args.length - 1] as (err: Error | null, result: unknown) => void;
        cb(null, { stdout: "", stderr: "" });
      });

    const result = await ensureInstagramCompatible(
      "user-abc-123/folder-456/movie.mov",
    );
    expect(result.storagePath).toBe(
      "user-abc-123/folder-456/movie.compat.mp4",
    );
  });

  it("throws VideoDecodeError for a corrupt source (ffprobe reports bad data)", async () => {
    mockExecFile.mockImplementationOnce((_c, _a, _o, cb) =>
      cb(new Error("ffprobe: invalid data found"), { stdout: "", stderr: "" }),
    );

    await expect(
      ensureInstagramCompatible("user-123/corrupt.mp4"),
    ).rejects.toBeInstanceOf(VideoDecodeError);
  });

  it("does NOT throw VideoDecodeError on a tool/infra failure (ffprobe missing) — rethrows so the caller falls back", async () => {
    mockExecFile.mockImplementationOnce((_c, _a, _o, cb) =>
      cb(Object.assign(new Error("spawn ffprobe ENOENT"), { code: "ENOENT" }), {
        stdout: "",
        stderr: "",
      }),
    );

    let caught: unknown;
    try {
      await ensureInstagramCompatible("user-123/valid.mp4");
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(VideoDecodeError);
  });

  it("re-encode path catches unsupported video codec (VP9)", async () => {
    mockExecFile
      .mockImplementationOnce((_c, _a, _o, cb) =>
        cb(null, makeFfprobeOutput("vp9", "opus", "webm")),
      )
      .mockImplementationOnce((..._args) => {
        const cb = _args[_args.length - 1] as (err: Error | null, result: unknown) => void;
        const args = _args[1] as string[];
        expect(args).toContain("libx264");
        cb(null, { stdout: "", stderr: "" });
      });

    const result = await ensureInstagramCompatible("user-123/clip.webm");
    expect(result.action).toBe("re-encoded");
    expect(result.storagePath).toBe("user-123/clip.compat.mp4");
  });
});
