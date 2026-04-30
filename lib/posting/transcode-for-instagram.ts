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
  objectExists,
  uploadLocalFile,
} from "@/lib/storage";

const execFileAsync = promisify(execFile);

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

async function probeWithFfprobe(localPath: string): Promise<ProbeResult> {
  const { stdout } = await execFileAsync(
    "ffprobe",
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
  await execFileAsync("ffmpeg", [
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
    "ffmpeg",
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

function getCompatStoragePath(originalPath: string): string {
  // Strip the existing extension and append .compat.mp4. Keeps the same
  // directory so per-user S3 prefixes stay intact.
  const dot = originalPath.lastIndexOf(".");
  const stem = dot > 0 ? originalPath.slice(0, dot) : originalPath;
  return `${stem}.compat.mp4`;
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
  const compatPath = getCompatStoragePath(originalStoragePath);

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
    throw new Error(
      `[transcode] ffprobe failed for ${originalStoragePath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  console.log(
    `[transcode] Probe ${originalStoragePath}: ext=${ext} video=${probe.videoCodec} audio=${probe.audioCodec} containers=${probe.containerFormats.join(",")}`,
  );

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
