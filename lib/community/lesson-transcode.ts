/**
 * Lesson-video transcoding: the PURE decision core.
 *
 * ## The problem this exists to fix (measured, 2026-08-02)
 *
 * Course lesson videos were served RAW. `.../lessons/[id]/play` signed
 * `lesson.videoPath` — the exact bytes the leader uploaded — and nothing in this
 * repo ever re-encoded one (`lib/transcode.ts` and
 * `lib/posting/transcode-for-instagram.ts` are both publish-path only). The
 * owner's own lessons were **2.55 GB, 3600x2026 @ 120fps** for a ten-minute
 * talking-head screen recording. Three of them re-encoded by hand went
 * 6.32 GB -> 226 MB — **28x** — with no visible quality loss.
 *
 * At 2.5 GB per lesson, EVERY student pays 2.5 GB of egress to watch one
 * lesson, and the leader pays a 2.5 GB upload to publish it. That is the whole
 * motivation: this is an egress bill and a time-to-first-frame problem, not a
 * cosmetic one.
 *
 * ## What this module is (and is not)
 *
 * Everything here is PURE: no ffmpeg, no S3, no Prisma, no clock. It decides
 * *what should happen* to a probed video and *which object a student should be
 * served*. The IO half lives in `lib/community/lesson-transcode-job.ts`; the
 * BullMQ registration in `worker/lesson-transcode.ts`.
 *
 * The split is the same one `lib/inspiration/video-mirror.ts` uses and for the
 * same reason: a module that constructs a `Worker` connects to Redis at import
 * time and can never be imported by a unit test, so every decision worth
 * testing has to live on this side of the line. Tests here run against ffprobe
 * JSON fixtures and hand-built MP4 box headers — never a real multi-GB encode.
 *
 * ## The four design decisions, and why
 *
 * **1. What students see while a transcode is in flight: THE ORIGINAL.** Not a
 * "processing" state. A lesson that plays nothing is strictly worse than one
 * that plays a big file — the student came to watch, and the leader may have
 * uploaded seconds before class. `resolveLessonVideoPlayback` therefore returns
 * the rendition only when it actually exists, and the original in every other
 * case. The transcode is a pure optimisation layered under an already-working
 * path; it is never on the critical path for playback.
 *
 * **2. When transcoding FAILS: the lesson stays playable, forever.** FAILED is a
 * terminal bookkeeping state, not an error surfaced to a student — playback
 * falls through to the original exactly as in (1). There is deliberately no
 * "retry on every play" behaviour: a source ffmpeg cannot handle will not
 * become handleable by burning another hour of CPU on it, and the row's FAILED
 * status plus the retained BullMQ job key are two independent guards against
 * exactly that.
 *
 * **3. The original is KEPT, never deleted.** Storage is ~$0.023/GB/month, so
 * keeping a 2.5 GB original costs ~$0.058/month — about a QUARTER of the egress
 * cost of ONE student streaming it once (~$0.09/GB * 2.5 GB = $0.22). The
 * economics are not close, and the asymmetry runs the other way too: a bad
 * rendition (wrong rotation, drifted audio, a bug in these very args) is
 * recoverable while the source exists and permanent once it does not. Deleting
 * the source to save a quarter of one view's egress would be trading an
 * irreversible risk for a rounding error.
 *
 * **4. Idempotency is enforced in THREE independent places** — see
 * `lessonTranscodeJobId` in lib/queue.ts (deterministic job id keyed on the
 * source object, so N enqueues are one job), `planLessonTranscode` here (an
 * already-web-sane source produces no encode at all), and the conditional
 * `updateMany` in lesson-transcode-job.ts (a rendition is only ever adopted if
 * the lesson still points at the video it was made from).
 */

/**
 * Suffix for a lesson's web rendition, appended to the source key's stem.
 *
 * DERIVED, not stored. `lessonRenditionPath(videoPath)` is a pure function of
 * the source key, which means the PATCH route can name and delete the rendition
 * of a video it is replacing WITHOUT having read `videoRenditionPath` first —
 * closing the narrow race where an in-flight job lands its rendition between
 * that read and the write, and would otherwise leak the object forever.
 *
 * Mirrors the `.compat.mp4` convention `lib/posting/transcode-for-instagram.ts`
 * already uses for the Instagram-compat cache, so the bucket has one naming
 * idiom for "a derived encode of this object" rather than two.
 */
export const LESSON_RENDITION_SUFFIX = ".web.mp4";

/**
 * The rendition key for a source video key. Same prefix as the source, so a
 * lesson's whole footprint stays under `community-courses/<org>/<lesson>/` and
 * the existing delete paths reach it.
 *
 * NOTE the rendition key does NOT satisfy `isLessonUploadPath` (which demands
 * exactly `<uuid>.<ext>`). That is correct and intentional: no client may ever
 * name this key. It is minted server-side, from a key that already passed that
 * check, and it is only ever written by the worker and read by the play route.
 */
export function lessonRenditionPath(videoPath: string): string {
  const dot = videoPath.lastIndexOf(".");
  const slash = videoPath.lastIndexOf("/");
  const stem = dot > slash + 1 && dot > 0 ? videoPath.slice(0, dot) : videoPath;
  return `${stem}${LESSON_RENDITION_SUFFIX}`;
}

// ─── Target profile ─────────────────────────────────────────────────────────

/**
 * Cap on the LONG edge, in pixels — not "width", and not a 1920x1080 box.
 *
 * For the 16:9 landscape screen recordings this feature exists for, a 1920 long
 * edge IS 1080p (verified against real ffmpeg 4.4: 3600x2026 -> 1920x1080).
 * Phrasing it as the long edge is what makes it correct for a portrait source
 * too — 1440x2560 -> 1080x1920 — where a width cap would have left a 2560-tall
 * video untouched and a 1920x1080 box would have crushed it to 607x1080.
 */
export const TARGET_LONG_EDGE = 1920;

/** Frame-rate ceiling. Above this we re-encode down to {@link TARGET_FPS}. */
export const TARGET_FPS = 30;

/**
 * Tolerance on the fps comparison. NTSC rates are 30000/1001 = 29.97 and
 * 60000/1001 = 59.94; without a tolerance, floating-point noise around a
 * nominal 30 could flag a perfectly fine 29.97 source for a pointless
 * re-encode. 0.6 clears every 30-ish rate and still rejects 60.
 */
export const FPS_TOLERANCE = 0.6;

/** x264 quality. 23 is the ffmpeg default and the brief's target. */
export const TARGET_CRF = 23;

/** AAC bitrate for the rendition's audio. */
export const TARGET_AUDIO_BITRATE = "128k";

/**
 * Overall-bitrate ceiling above which a re-encode pays for itself even when
 * every other axis is already fine.
 *
 * 8 Mbps is roughly 2x what 1080p30 CRF 23 lands at for this kind of content,
 * so anything above it has real headroom to give back. Below it, a re-encode
 * would spend CPU and lose a generation of quality for a marginal egress win —
 * which is why this is a ceiling and not a target. The owner's source was
 * ~34 Mbps (2.55 GB / 10 min), i.e. four times over.
 */
export const MAX_WEB_BITRATE_BPS = 8_000_000;

/** The one video codec a browser can be relied on to play from an mp4. */
const TARGET_VIDEO_CODEC = "h264";

/** The one audio codec ditto. */
const TARGET_AUDIO_CODEC = "aac";

/** ffprobe `format_name` tokens that mean "this is already an MP4 container". */
const MP4_CONTAINER_TOKENS = new Set(["mp4", "isom", "m4a", "3gp4"]);

// ─── Probe parsing ──────────────────────────────────────────────────────────

/** The subset of an ffprobe report the transcode decision actually uses. */
export interface LessonVideoProbe {
  readonly width: number | null;
  readonly height: number | null;
  /** Frames per second, from `avg_frame_rate` (falling back to `r_frame_rate`). */
  readonly fps: number | null;
  readonly videoCodec: string | null;
  /** `null` means the file has NO audio stream — a silent screen recording. */
  readonly audioCodec: string | null;
  readonly containerFormats: readonly string[];
  /** Overall bitrate in bits/sec, or `null` when it cannot be derived. */
  readonly bitRateBps: number | null;
  readonly durationSec: number | null;
  readonly sizeBytes: number | null;
}

/**
 * Parse an ffprobe rational frame rate (`"30000/1001"`, `"120/1"`, `"0/0"`).
 * Returns `null` for the unknown/zero-denominator forms ffprobe emits for
 * streams it could not measure, so callers never divide by zero or compare
 * against NaN.
 */
export function parseFrameRate(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const [num, den] = value.split("/");
  const n = Number(num);
  const d = den === undefined ? 1 : Number(den);
  if (!Number.isFinite(n) || !Number.isFinite(d) || d === 0 || n <= 0) {
    return null;
  }
  return n / d;
}

function firstFiniteNumber(...values: unknown[]): number | null {
  for (const v of values) {
    const n = typeof v === "string" ? Number(v) : v;
    if (typeof n === "number" && Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

/**
 * Project `ffprobe -print_format json -show_format -show_streams` output onto
 * {@link LessonVideoProbe}. Tolerant by construction: every field is optional in
 * ffprobe's output and a missing one must degrade the decision, never throw.
 *
 * The overall bitrate falls back to `size * 8 / duration` because
 * `format.bit_rate` is absent on some containers — and bitrate is one of the
 * five re-encode triggers, so silently losing it would let a 34 Mbps file that
 * happens to be 1080p30 slip through as "already fine".
 */
export function parseLessonVideoProbe(raw: unknown): LessonVideoProbe {
  const root = (raw ?? {}) as {
    streams?: Array<Record<string, unknown>>;
    format?: Record<string, unknown>;
  };
  const streams = Array.isArray(root.streams) ? root.streams : [];
  const video = streams.find((s) => s.codec_type === "video");
  const audio = streams.find((s) => s.codec_type === "audio");
  const format = root.format ?? {};

  const durationSec = firstFiniteNumber(format.duration, video?.duration);
  const sizeBytes = firstFiniteNumber(format.size);
  const declaredBitrate = firstFiniteNumber(format.bit_rate);
  const derivedBitrate =
    declaredBitrate === null && sizeBytes !== null && durationSec !== null
      ? (sizeBytes * 8) / durationSec
      : null;

  return {
    width: firstFiniteNumber(video?.width),
    height: firstFiniteNumber(video?.height),
    fps:
      parseFrameRate(video?.avg_frame_rate) ??
      parseFrameRate(video?.r_frame_rate),
    videoCodec:
      typeof video?.codec_name === "string" ? video.codec_name : null,
    audioCodec:
      typeof audio?.codec_name === "string" ? audio.codec_name : null,
    containerFormats:
      typeof format.format_name === "string"
        ? format.format_name.split(",").map((s) => s.trim())
        : [],
    bitRateBps: declaredBitrate ?? derivedBitrate,
    durationSec,
    sizeBytes,
  };
}

/** Long edge in pixels, orientation-independent. `null` if dimensions are unknown. */
export function longEdge(probe: LessonVideoProbe): number | null {
  if (probe.width === null || probe.height === null) return null;
  return Math.max(probe.width, probe.height);
}

// ─── faststart detection ────────────────────────────────────────────────────

/**
 * Where the `moov` atom sits relative to `mdat`, from the first bytes of a file.
 *
 * `"leading"`  — moov comes first: playback can start before the file is fully
 *                downloaded. This is what `+faststart` produces.
 * `"trailing"` — mdat comes first: a player must fetch to the END of the file
 *                (potentially gigabytes) before it can show frame one. This is
 *                ffmpeg's DEFAULT output layout, which is exactly why an
 *                otherwise-perfect mp4 can still be unwatchable over a network.
 * `"unknown"`  — not ISO-BMFF, truncated, or the verdict lies past the buffer.
 *
 * This walks TOP-LEVEL box headers only — 8 or 16 bytes each — and skips over
 * box bodies by their declared size, so a 64 KB head is far more than enough to
 * reach the verdict on any real file. It never needs the moov CONTENTS.
 *
 * `unknown` is treated by {@link planLessonTranscode} as "not leading", i.e. it
 * remuxes. That is the safe direction: a needless remux costs one cheap
 * stream-copy and a duplicate object, while wrongly assuming faststart would
 * leave the original slow-start problem in place with no signal.
 */
export type MoovPosition = "leading" | "trailing" | "unknown";

export function moovPosition(head: Buffer): MoovPosition {
  let offset = 0;
  // 8 bytes is the minimum box header (4 size + 4 type).
  while (offset + 8 <= head.length) {
    const size32 = head.readUInt32BE(offset);
    const type = head.toString("latin1", offset + 4, offset + 8);
    if (type === "moov") return "leading";
    if (type === "mdat") return "trailing";

    let boxSize: number;
    if (size32 === 1) {
      // 64-bit largesize follows the type. Read it as a JS number — a box
      // larger than 2^53 bytes does not exist.
      if (offset + 16 > head.length) return "unknown";
      const hi = head.readUInt32BE(offset + 8);
      const lo = head.readUInt32BE(offset + 12);
      boxSize = hi * 0x1_0000_0000 + lo;
    } else if (size32 === 0) {
      // "extends to end of file" — nothing can follow, so there is no moov
      // ahead of whatever this is.
      return "unknown";
    } else {
      boxSize = size32;
    }
    // A box that claims to be smaller than its own header is malformed; bail
    // rather than loop forever on a zero/negative advance.
    if (boxSize < 8) return "unknown";
    offset += boxSize;
  }
  return "unknown";
}

/**
 * How many bytes of the file `moovPosition` should be given. `ftyp` is ~24-32
 * bytes and a faststart `moov` follows it immediately, so 64 KB covers even
 * files padded with `free` boxes, while staying a trivially cheap read.
 */
export const MOOV_PROBE_BYTES = 64 * 1024;

// ─── The plan ───────────────────────────────────────────────────────────────

export type LessonTranscodeAction =
  /** Full re-encode to the target profile. */
  | "transcode"
  /** Stream-copy into mp4 with +faststart. No decode, no quality loss. */
  | "remux"
  /** The source is already web-sane AND faststart. Serve it as-is. */
  | "skip"
  /** ffprobe found no video stream. Terminal; never retried. */
  | "unplayable";

export interface LessonTranscodePlan {
  readonly action: LessonTranscodeAction;
  /** Human-readable justification, logged and worth keeping stable for greps. */
  readonly reason: string;
}

/**
 * Decide what to do with a probed lesson video.
 *
 * The ordering matters. A re-encode is checked FIRST because it subsumes every
 * other fix (it always writes mp4/h264/aac with +faststart), so the cheaper
 * branches below only ever see a source that is already correct on all five
 * re-encode axes and merely needs its container or atom order changed.
 */
export function planLessonTranscode(
  probe: LessonVideoProbe,
  opts: { moov: MoovPosition },
): LessonTranscodePlan {
  if (!probe.videoCodec) {
    return {
      action: "unplayable",
      reason: "no video stream — nothing to transcode",
    };
  }

  const edge = longEdge(probe);
  const reasons: string[] = [];
  if (probe.videoCodec !== TARGET_VIDEO_CODEC) {
    reasons.push(`video codec ${probe.videoCodec} != ${TARGET_VIDEO_CODEC}`);
  }
  if (probe.audioCodec !== null && probe.audioCodec !== TARGET_AUDIO_CODEC) {
    reasons.push(`audio codec ${probe.audioCodec} != ${TARGET_AUDIO_CODEC}`);
  }
  if (edge !== null && edge > TARGET_LONG_EDGE) {
    reasons.push(`long edge ${edge}px > ${TARGET_LONG_EDGE}px`);
  }
  if (probe.fps !== null && probe.fps > TARGET_FPS + FPS_TOLERANCE) {
    reasons.push(`${probe.fps.toFixed(2)}fps > ${TARGET_FPS}fps`);
  }
  if (probe.bitRateBps !== null && probe.bitRateBps > MAX_WEB_BITRATE_BPS) {
    reasons.push(
      `${(probe.bitRateBps / 1e6).toFixed(1)}Mbps > ${MAX_WEB_BITRATE_BPS / 1e6}Mbps`,
    );
  }
  if (reasons.length > 0) {
    return { action: "transcode", reason: reasons.join("; ") };
  }

  const isMp4 = probe.containerFormats.some((f) => MP4_CONTAINER_TOKENS.has(f));
  if (!isMp4) {
    return {
      action: "remux",
      reason: `container ${probe.containerFormats.join(",") || "unknown"} is not mp4 — stream-copy remux`,
    };
  }
  if (opts.moov === "leading") {
    return {
      action: "skip",
      reason: "already mp4/h264/aac within the target profile, moov leads",
    };
  }
  return {
    action: "remux",
    reason:
      opts.moov === "trailing"
        ? "moov atom trails mdat — stream-copy remux for faststart"
        : "moov position undetermined — stream-copy remux for faststart",
  };
}

// ─── ffmpeg argv ────────────────────────────────────────────────────────────

/**
 * The scale filter. Caps the LONG edge at {@link TARGET_LONG_EDGE} in either
 * orientation and lets the short edge follow the aspect ratio.
 *
 * `-2` (not `-1`) on the free axis rounds to an EVEN number, which yuv420p
 * requires — an odd dimension makes libx264 fail outright.
 *
 * Verified empirically against the installed ffmpeg 4.4 (the version
 * `@ffmpeg-installer/ffmpeg@^1.1.0` ships): 3600x2026 -> 1920x1080 and
 * 1440x2560 -> 1080x1920. Expression-valued `-2` is honoured; this is not
 * assumed from docs.
 */
const SCALE_FILTER =
  `scale='if(gte(iw,ih),min(${TARGET_LONG_EDGE},iw),-2)':` +
  `'if(gte(iw,ih),-2,min(${TARGET_LONG_EDGE},ih))'`;

/**
 * argv for the full re-encode. Every clause that is CONDITIONAL is conditional
 * for a reason:
 *
 *  - the scale filter is omitted when the source already fits, so a 1280x720
 *    source is never UPSCALED to 1920 (which would inflate it, the exact
 *    opposite of the point);
 *  - `-r 30` is omitted when the source is at or below 30fps, so a cinematic
 *    24fps lesson is not resampled up to 30 (judder, and more bytes);
 *  - `-an` replaces the audio encoder when there is no audio stream, because
 *    `-c:a aac` against a file with no audio makes ffmpeg fail the mapping.
 *
 * `-threads 2` is a deliberate ceiling, not a tuning guess: this job runs on the
 * `housekeeping` worker, which is the SAME Railway service that publishes
 * scheduled posts. An unbounded x264 will take every core it can see and delay
 * a time-critical publish. Two cores keeps the container responsive; nobody is
 * waiting on this job, so throughput is not the constraint.
 *
 * `-preset veryfast` for the same reason. Against a 120fps 4K source the DECODE
 * dominates, and preset mostly trades CPU for ~10-15% bitrate at equal CRF — a
 * 24x size reduction that finishes is worth more than a 28x one that ties up
 * the worker for an hour.
 */
export function buildLessonTranscodeArgs(
  inputPath: string,
  outputPath: string,
  probe: LessonVideoProbe,
): string[] {
  const args = ["-y", "-i", inputPath];

  const edge = longEdge(probe);
  if (edge !== null && edge > TARGET_LONG_EDGE) {
    args.push("-vf", SCALE_FILTER);
  }

  args.push(
    "-c:v",
    "libx264",
    "-crf",
    String(TARGET_CRF),
    "-preset",
    "veryfast",
    "-profile:v",
    "high",
    "-pix_fmt",
    "yuv420p",
  );

  if (probe.fps !== null && probe.fps > TARGET_FPS + FPS_TOLERANCE) {
    args.push("-r", String(TARGET_FPS));
  }

  if (probe.audioCodec === null) {
    args.push("-an");
  } else {
    args.push("-c:a", "aac", "-b:a", TARGET_AUDIO_BITRATE, "-ac", "2");
  }

  args.push(
    "-movflags",
    "+faststart",
    "-threads",
    "2",
    "-max_muxing_queue_size",
    "1024",
    outputPath,
  );
  return args;
}

/**
 * argv for the stream-copy remux: container -> mp4, moov -> front, zero decode
 * and therefore zero quality loss. Seconds even on a multi-GB file, because it
 * is an IO copy rather than an encode.
 */
export function buildLessonRemuxArgs(
  inputPath: string,
  outputPath: string,
): string[] {
  return [
    "-y",
    "-i",
    inputPath,
    "-c",
    "copy",
    "-movflags",
    "+faststart",
    "-max_muxing_queue_size",
    "1024",
    outputPath,
  ];
}

// ─── Playback resolution ────────────────────────────────────────────────────

/** The lesson columns playback resolution needs. Structural, so tests need no Prisma. */
export interface LessonPlaybackVideo {
  readonly videoPath: string | null;
  readonly videoRenditionPath?: string | null;
}

export interface ResolvedLessonVideo {
  /** The storage key to sign. `null` when the lesson has no video at all. */
  readonly path: string | null;
  readonly source: "rendition" | "original" | "none";
}

/**
 * Which object a student should be served for a lesson's video.
 *
 * The rendition when one exists; the ORIGINAL in every other case — in flight,
 * failed, skipped, never considered, or a legacy row. That single fallback is
 * design decisions (1) and (2) above, expressed as three lines of code: there
 * is no state of this system in which a lesson with bytes on disk refuses to
 * play, because there is no branch here that can return `null` for a lesson
 * that has a `videoPath`.
 *
 * `videoTranscodeStatus` is deliberately NOT consulted. The presence of a
 * rendition key is the only fact that matters, and making playback depend on
 * two columns agreeing would create a state (READY with no key, or a key with a
 * stale status) where a student gets nothing. The status column is bookkeeping
 * for the enqueue side and for humans.
 */
export function resolveLessonVideoPlayback(
  lesson: LessonPlaybackVideo,
): ResolvedLessonVideo {
  if (!lesson.videoPath) return { path: null, source: "none" };
  if (lesson.videoRenditionPath) {
    return { path: lesson.videoRenditionPath, source: "rendition" };
  }
  return { path: lesson.videoPath, source: "original" };
}

/**
 * Should a lesson PATCH that is setting `videoPath` enqueue a transcode?
 *
 * TRUE only when the PATCH is actually attaching a NEW video. Re-sending the
 * same path (a client that re-saves the form, a title edit that echoes the
 * whole object back) must not re-enqueue: the asset has already been considered
 * and re-considering it is the "transcode the same asset twice" failure the
 * brief calls out.
 *
 * This is the FIRST of the three idempotency layers — the cheap one that keeps
 * duplicate work out of Redis entirely. It is not the strongest, and it is not
 * meant to be; see the module docblock.
 */
export function shouldEnqueueLessonTranscode(args: {
  nextVideoPath: string | null | undefined;
  currentVideoPath: string | null;
}): boolean {
  const next = args.nextVideoPath;
  if (typeof next !== "string" || next.length === 0) return false;
  return next !== args.currentVideoPath;
}
