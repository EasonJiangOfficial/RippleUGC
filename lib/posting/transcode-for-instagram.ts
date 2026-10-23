/**
 * Ensure a video stored in S3 is compliant with Instagram's Reels Content
 * Publishing API specs before we hand its URL to graph.instagram.com.
 *
 * Instagram's spec (from developers.facebook.com/docs/instagram-platform/
 * instagram-graph-api/reference/ig-user/media):
 *
 *   - Container: MOV or MP4 (no edit lists, moov atom at front of file)
 *   - Video codec: H.264 or HEVC, progressive scan, closed GOP, 4:2:0
 *   - Audio codec: AAC, ≤48 kHz, mono or stereo
 *   - Frame rate: 23–60 fps
 *
 * We optimize for ZERO quality loss: stream-copy when the input codecs are
 * already supported (just a container remux + faststart), and only fall back
 * to a re-encode for unsupported codecs (ProRes, DNxHD, VP9, etc).
 *
 * The compatible version is cached at `<original-path>.compat.mp4` in the
 * same S3 bucket so re-publishing the same video skips the work.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promises as fsPromises } from "node:fs";
import {
  downloadToLocalFile,
  instagramCompatPath,
  objectExists,
  uploadLocalFile,
} from "@/lib/storage";

const execFileAsync = promisify(execFile);

/**
 * ffmpeg/ffprobe binary resolution: env override → npm-installed binary →
 * bare PATH name. Resolved LAZILY (per binary, memoized) — never at module
 * load.
 *
 * WHY the installer packages: the publish worker's Railway service is built
 * with Railpack, which ignores nixpacks.toml's `aptPkgs = ["ffmpeg", …]`.
 * (This used to add "only the warmup service uses Dockerfile.worker, which
 * apt-installs ffmpeg" — both halves were stale: that service was removed on
 * 2026-07-12 with worker/warmup.ts and Dockerfile.warmup, and Dockerfile.worker
 * itself was deleted on 2026-09-06 because nothing built it. NO image in this
 * repo apt-installs ffmpeg for the worker any more, which makes the installer
 * packages below the ONLY source of the binaries, not a fallback.)
 * Spawning a bare "ffprobe" there ENOENTs — the production
 * "Transcoding failed: spawn ffprobe ENOENT — proceeding with original"
 * incident — which silently skips BOTH the IG-compat transcode and the
 * corrupt-source decode gate. The @ffmpeg-installer/@ffprobe-installer
 * packages ship the binaries inside node_modules (per-platform
 * optionalDependencies), so the spawn works no matter how the image was
 * built. Env overrides (FFMPEG_PATH / FFPROBE_PATH) let an image that DOES
 * have system binaries prefer those.
 *
 * WHY lazy: the installer packages THROW inside their entrypoint when the
 * platform-specific optional dependency is missing/corrupt (e.g. npm skipped
 * `@ffprobe-installer/linux-x64`). worker/index.ts imports this module at
 * boot, so a top-level installer import would crash the whole worker at
 * startup before any fallback could apply. Resolving lazily inside a
 * try/catch means a broken installer package degrades to the bare PATH name
 * (exactly the pre-installer behavior: ENOENT at spawn time → the callers'
 * existing infra-failure fallback), never a boot crash.
 */
function extractInstallerPath(mod: unknown): string | null {
  if (typeof mod !== "object" || mod === null) return null;
  const namespace = mod as { path?: unknown; default?: unknown };
  const candidate =
    typeof namespace.path === "string"
      ? namespace.path
      : typeof namespace.default === "object" && namespace.default !== null
        ? (namespace.default as { path?: unknown }).path
        : null;
  return typeof candidate === "string" && candidate.length > 0
    ? candidate
    : null;
}

async function resolveBinary(
  envValue: string | undefined,
  loadInstaller: () => Promise<unknown>,
  bareName: string,
): Promise<string> {
  const fromEnv = envValue?.trim();
  if (fromEnv) return fromEnv;
  try {
    const installerPath = extractInstallerPath(await loadInstaller());
    if (installerPath) return installerPath;
  } catch {
    // Installer package missing/corrupt (its entrypoint throws when the
    // platform optionalDependency was skipped). NEVER propagate — fall
    // through to the bare PATH name.
  }
  return bareName;
}

let ffmpegBinPromise: Promise<string> | null = null;
let ffprobeBinPromise: Promise<string> | null = null;

/** Lazily-resolved ffmpeg binary path (memoized). Exported for tests. */
export function getFfmpegBin(): Promise<string> {
  ffmpegBinPromise ??= resolveBinary(
    process.env.FFMPEG_PATH,
    () => import("@ffmpeg-installer/ffmpeg"),
    "ffmpeg",
  );
  return ffmpegBinPromise;
}

/** Lazily-resolved ffprobe binary path (memoized). Exported for tests. */
export function getFfprobeBin(): Promise<string> {
  ffprobeBinPromise ??= resolveBinary(
    process.env.FFPROBE_PATH,
    () => import("@ffprobe-installer/ffprobe"),
    "ffprobe",
  );
  return ffprobeBinPromise;
}

// Instagram Reels-supported codecs.
const SUPPORTED_VIDEO_CODECS = new Set(["h264", "hevc"]);
const SUPPORTED_AUDIO_CODECS = new Set(["aac"]);

// Containers that we accept as-is (skip transcode entirely). MOV is in IG's
// allowed list, but iPhone .MOVs typically have moov-atom-at-end which IG
// rejects — so we always remux MOV to MP4 with faststart to be safe.
const COMPLIANT_EXTENSIONS = new Set(["mp4"]);

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: {
    format_name?: string;
    duration?: string;
  };
}

interface ProbeResult {
  videoCodec: string | null;
  audioCodec: string | null;
  containerFormats: string[];
}

/**
 * Thrown when a video cannot be decoded by ffprobe (truncated/corrupt source —
 * e.g. a missing moov atom or "Invalid data found") or has no video stream.
 * Lets callers distinguish "the source is broken → fail the post" from a
 * transcode-tool hiccup on an otherwise-valid file.
 */
export class VideoDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VideoDecodeError";
  }
}

/**
 * ffprobe stderr/message markers that mean the MEDIA itself is undecodable
 * (truncated/corrupt source). Kept tight so we only ever fail a post when
 * ffprobe explicitly complained about the file's data.
 */
const MEDIA_DECODE_MARKERS = [
  "moov atom not found",
  "invalid data found",
  "could not find codec",
  "does not contain any stream",
  "no streams",
];

/**
 * Distinguish a genuine media-decode failure (→ VideoDecodeError → fail the
 * post) from a tool/infra failure (→ rethrow → caller proceeds / falls back).
 *
 * CRITICAL: an infra failure must NEVER fail a valid post. So `ffprobe` being
 * missing (ENOENT), killed/timed-out, exceeding maxBuffer, or returning
 * malformed JSON are all treated as NON-media — only a non-zero exit whose
 * stderr matches a known decode-failure marker counts as a media verdict.
 */
export function isMediaDecodeFailure(err: unknown): boolean {
  const e = err as {
    code?: unknown;
    killed?: boolean;
    signal?: unknown;
    stderr?: unknown;
    message?: string;
  };
  if (e?.code === "ENOENT") return false; // ffprobe binary not found
  if (e?.killed === true || e?.signal) return false; // timeout / killed
  if (typeof e?.code === "string" && e.code.toUpperCase().includes("MAXBUFFER")) {
    return false; // ffprobe output too large — not a media verdict
  }
  if (err instanceof SyntaxError) return false; // JSON.parse on odd output
  const haystack = `${typeof e?.stderr === "string" ? e.stderr : ""} ${
    e?.message ?? ""
  }`.toLowerCase();
  return MEDIA_DECODE_MARKERS.some((m) => haystack.includes(m));
}

async function probeWithFfprobe(localPath: string): Promise<ProbeResult> {
  const { stdout } = await execFileAsync(
    await getFfprobeBin(),
    [
      "-v",
      "error",
      "-print_format",
      "json",
      "-show_format",
      "-show_streams",
      localPath,
    ],
    { maxBuffer: 1024 * 1024 },
  );
  const parsed = JSON.parse(stdout) as FfprobeOutput;

  const videoStream = parsed.streams?.find((s) => s.codec_type === "video");
  const audioStream = parsed.streams?.find((s) => s.codec_type === "audio");
  const containerFormats =
    parsed.format?.format_name?.split(",").map((s) => s.trim()) ?? [];

  return {
    videoCodec: videoStream?.codec_name ?? null,
    audioCodec: audioStream?.codec_name ?? null,
    containerFormats,
  };
}

function getExtension(path: string): string {
  const dot = path.lastIndexOf(".");
  if (dot < 0 || dot === path.length - 1) return "";
  return path.slice(dot + 1).toLowerCase();
}

/**
 * Compatible if container extension is mp4 AND video+audio codecs are
 * IG-supported. We don't trust .mov even if codecs match — moov-at-front
 * isn't easily detectable without trace parsing, and most .mov files in
 * the wild fail the check.
 */
function isAlreadyCompliant(probe: ProbeResult, ext: string): boolean {
  if (!COMPLIANT_EXTENSIONS.has(ext)) return false;
  if (!probe.videoCodec || !SUPPORTED_VIDEO_CODECS.has(probe.videoCodec)) {
    return false;
  }
  // Audio is optional — some Reels are silent
  if (probe.audioCodec && !SUPPORTED_AUDIO_CODECS.has(probe.audioCodec)) {
    return false;
  }
  return true;
}

function canStreamCopy(probe: ProbeResult): boolean {
  const videoOk =
    probe.videoCodec !== null && SUPPORTED_VIDEO_CODECS.has(probe.videoCodec);
  const audioOk =
    probe.audioCodec === null ||
    SUPPORTED_AUDIO_CODECS.has(probe.audioCodec);
  return videoOk && audioOk;
}

/**
 * Stream-copy remux from any container into MP4 with faststart. Zero quality
 * loss — `-c copy` doesn't decode/re-encode. Only the container changes.
 */
async function remuxStreamCopy(
  inputPath: string,
  outputPath: string,
): Promise<void> {
  await execFileAsync(await getFfmpegBin(), [
    "-y",
    "-i",
    inputPath,
    "-c",
    "copy",
    "-movflags",
    "+faststart",
    "-map_metadata",
    "-1",
    outputPath,
  ]);
}

/**
 * Re-encode to MP4/H.264/AAC. CRF 17 is visually lossless (the JND threshold
 * for h264 is around CRF 17–18 — most viewers can't distinguish it from the
 * source). Used only when stream-copy isn't possible (ProRes, DNxHD, etc.).
 */
async function reencodeToCompliant(
  inputPath: string,
  outputPath: string,
): Promise<void> {
  await execFileAsync(
    await getFfmpegBin(),
    [
      "-y",
      "-i",
      inputPath,
      "-c:v",
      "libx264",
      "-crf",
      "17",
      "-preset",
      "medium",
      "-pix_fmt",
      "yuv420p", // 4:2:0 chroma — IG requirement
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-movflags",
      "+faststart",
      "-map_metadata",
      "-1",
      outputPath,
    ],
    { maxBuffer: 4 * 1024 * 1024 },
  );
}

interface EnsureCompatibleResult {
  /** S3 storage path the publish flow should use. */
  storagePath: string;
  /** What happened — useful for activity log. */
  action: "skipped" | "remuxed" | "re-encoded";
}

/**
 * Returns either the original storage path (already compliant) or a path to
 * a cached / freshly-transcoded `.compat.mp4` version. The publish flow
 * should call `getPublicUrl(result.storagePath)` after this returns.
 */
export async function ensureInstagramCompatible(
  originalStoragePath: string,
): Promise<EnsureCompatibleResult> {
  const ext = getExtension(originalStoragePath);
  const compatPath = instagramCompatPath(originalStoragePath);

  // 1. If a previously-cached compat version exists, use it without
  //    re-downloading the source.
  if (await objectExists(compatPath)) {
    console.log(
      `[transcode] Cached compat version already exists at ${compatPath}`,
    );
    return { storagePath: compatPath, action: "skipped" };
  }

  // 2. Pull source down to /tmp and probe it.
  const tempDir = tmpdir();
  const sourceLocalPath = join(tempDir, `${randomUUID()}.${ext || "bin"}`);
  const compatLocalPath = join(tempDir, `${randomUUID()}.compat.mp4`);

  await downloadToLocalFile(originalStoragePath, sourceLocalPath);
  let probe: ProbeResult;
  try {
    probe = await probeWithFfprobe(sourceLocalPath);
  } catch (err) {
    await fsPromises.unlink(sourceLocalPath).catch(() => {});
    if (isMediaDecodeFailure(err)) {
      throw new VideoDecodeError(
        `[transcode] ffprobe could not decode ${originalStoragePath}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    // Tool/infra failure (ffprobe missing, killed, oversized output, malformed
    // JSON) — NOT a media verdict. Rethrow so the worker falls back to the
    // original rather than failing a valid post.
    throw err instanceof Error
      ? err
      : new Error(
          `[transcode] ffprobe error for ${originalStoragePath}: ${String(err)}`,
        );
  }

  console.log(
    `[transcode] Probe ${originalStoragePath}: ext=${ext} video=${probe.videoCodec} audio=${probe.audioCodec} containers=${probe.containerFormats.join(",")}`,
  );

  // No video stream at all (e.g. an audio-only or non-video file) — a media
  // verdict ffprobe can give on a "successful" probe. Fail rather than feed a
  // streamless file into the transcoder (which would fall back to original).
  if (!probe.videoCodec) {
    await fsPromises.unlink(sourceLocalPath).catch(() => {});
    throw new VideoDecodeError(
      `${originalStoragePath} has no decodable video stream`,
    );
  }

  // 3. Already compliant → use original, don't waste S3 storage on a
  //    duplicate. Don't even create the .compat.mp4 cache key.
  if (isAlreadyCompliant(probe, ext)) {
    await fsPromises.unlink(sourceLocalPath).catch(() => {});
    console.log(
      `[transcode] ${originalStoragePath} is already IG-compliant, skipping`,
    );
    return { storagePath: originalStoragePath, action: "skipped" };
  }

  // 4. Transcode — stream-copy when codecs are supported, re-encode otherwise.
  let action: "remuxed" | "re-encoded";
  try {
    if (canStreamCopy(probe)) {
      action = "remuxed";
      console.log(
        `[transcode] Stream-copy remuxing ${originalStoragePath} → ${compatPath} (zero quality loss)`,
      );
      await remuxStreamCopy(sourceLocalPath, compatLocalPath);
    } else {
      action = "re-encoded";
      console.log(
        `[transcode] Re-encoding ${originalStoragePath} (codec ${probe.videoCodec}/${probe.audioCodec} not stream-copyable) → CRF 17 visually lossless`,
      );
      await reencodeToCompliant(sourceLocalPath, compatLocalPath);
    }

    await uploadLocalFile(compatPath, compatLocalPath, "video/mp4");
  } finally {
    // Always clean up local scratch files, even on failure.
    await fsPromises.unlink(sourceLocalPath).catch(() => {});
    await fsPromises.unlink(compatLocalPath).catch(() => {});
  }

  console.log(
    `[transcode] ${originalStoragePath} ${action} → cached at ${compatPath}`,
  );
  return { storagePath: compatPath, action };
}

/**
 * Pre-publish gate: validate that a stored video is actually decodable and
 * contains a video stream. Throws VideoDecodeError if ffprobe can't read it
 * (corrupt/truncated — e.g. a missing moov atom) or there's no video stream.
 *
 * Used for ALL publish targets (not just Instagram, whose transcoder already
 * probes) so a corrupt source — e.g. a truncated Google Drive import — fails
 * the post with a clear reason instead of being shipped as a broken asset that
 * the platforms reject. Downloads to /tmp and always cleans up.
 */
export async function assertDecodableVideo(
  originalStoragePath: string,
): Promise<void> {
  const ext = getExtension(originalStoragePath);
  const localPath = join(tmpdir(), `${randomUUID()}.${ext || "bin"}`);
  try {
    await downloadToLocalFile(originalStoragePath, localPath);
    let probe: ProbeResult;
    try {
      probe = await probeWithFfprobe(localPath);
    } catch (err) {
      if (isMediaDecodeFailure(err)) {
        throw new VideoDecodeError(
          `ffprobe could not decode ${originalStoragePath}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
      // Tool/infra failure — not a media verdict. Rethrow as a plain error so
      // the worker logs a warning and proceeds instead of failing a valid post.
      throw err instanceof Error ? err : new Error(String(err));
    }
    if (!probe.videoCodec) {
      throw new VideoDecodeError(
        `${originalStoragePath} has no decodable video stream`,
      );
    }
  } finally {
    await fsPromises.unlink(localPath).catch(() => {});
  }
}
