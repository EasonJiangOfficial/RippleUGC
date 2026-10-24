/**
 * The cover FILMSTRIP — server-rendered frames, so the frame picker works for
 * every codec instead of only the ones the viewer's browser can decode.
 *
 * ── The bug this exists to kill ───────────────────────────────────────────
 * `VideoCoverPicker` used to point a `<video>` at `/api/videos/[id]/stream`
 * and scrub it. That works for H.264/MP4 and fails silently for everything
 * else. This is a UGC product: an iPhone records `.mov`/HEVC and a Mac exports
 * `.mov`/ProRes, so "everything else" is most of what real creators upload.
 * Chrome decodes ProRes never and HEVC only with hardware support, so the
 * preview went solid black, `onLoadedMetadata` never fired, `durationMs`
 * stayed 0, the slider silently became a FAKE one-second track, and the
 * timestamp read "0:01" for a thumb sitting at 60%. Worst of all, "Use this
 * frame" stayed enabled the whole time and cheerfully saved a `frameMs` for a
 * frame nobody had ever seen.
 *
 * ── The shape of the fix ──────────────────────────────────────────────────
 * ffmpeg renders N stills across the video and TILES them into one horizontal
 * sprite JPEG, cached in the bucket. The picker scrubs that sprite with CSS.
 *
 * That choice is what keeps scrubbing responsive WITHOUT extracting a frame
 * per input event: there is no per-drag server call at all, because every
 * frame the slider can land on is already in the one image the browser
 * fetched. Debouncing a per-frame endpoint would still put a spinner between
 * the creator's hand and the picture; this puts none.
 *
 * It also makes the picker HONEST by construction. The slider is indexed by
 * TILE, not by millisecond, so the offset that gets saved is exactly the
 * offset of the tile on screen. There is no scale to invent when duration is
 * unknown — no filmstrip means no slider at all, which is why the fake
 * 1000 ms track cannot come back.
 *
 * ── Why the source is DOWNLOADED first, never handed to ffmpeg as a URL ───
 * ⛔ The worker's ffmpeg/ffprobe are the @ffmpeg-installer/@ffprobe-installer
 * STATIC builds (johnvansickle). Statically linked glibc cannot resolve a
 * hostname: given an `http(s)://<host>/…` input they SEGFAULT in the DNS
 * lookup, exit with an EMPTY stderr, and the job logs only
 * `Command failed: …/ffprobe … https://…amazonaws.com/…`. Every filmstrip job
 * in production died that way (2026-10-17 → 10-23: 5 videos, 10 attempts,
 * 0 sprites) and the picker said "We could not read frames from this video"
 * for every video. Reproduced on the shipped 5.2.0 binary: a local file
 * works, `tls://<ip>` works, `http://<hostname>` crashes. So the job copies
 * the object to local disk with the S3 SDK (what `lesson-transcode` has
 * always done) and ffmpeg only ever opens a local path.
 *
 * ── Why frames are seeked, not decoded straight through ───────────────────
 * Each still is a separate `-ss <t> -i <local file>` run. `-ss` BEFORE `-i`
 * is an input seek, so ffmpeg jumps to the keyframe instead of decoding from
 * byte zero. A single `-vf fps=..,tile=..` pass would be one process but a
 * full decode of every byte.
 *
 * ── Where it runs ─────────────────────────────────────────────────────────
 * The Railway worker, via `filmstripQueue` (see lib/queue.ts and
 * worker/filmstrip.ts), for the same reason `lesson-transcode` does: ffmpeg
 * has never run inside the Next app, and the @ffmpeg-installer binary is not
 * traced into a Vercel function. The route only ever reads the cache and
 * reports the job's state.
 *
 * ── Where it is cached ────────────────────────────────────────────────────
 * `filmstrips/<userId>/<videoId>.<durationMs>.<frames>.jpg` — a NEW key, never
 * an overwrite of a source object. The two numbers the picker needs ride in
 * the key itself, so one `ListObjectsV2` on the prefix answers "is it ready,
 * and what is it" with no schema change and no status table.
 */

/** Tile height in the sprite. Tall enough to judge a frame, small enough that
 *  48 of them side by side stay a sane JPEG. */
export const FILMSTRIP_TILE_HEIGHT = 320;

/** Bounds on tile WIDTH, so one pathological aspect ratio cannot make a sprite
 *  that no browser will decode. 180 is 9:16 at this height; 568 is 16:9. */
export const FILMSTRIP_MIN_TILE_WIDTH = 180;
export const FILMSTRIP_MAX_TILE_WIDTH = 568;

/**
 * How many stills to render, and the floor/ceiling around it.
 *
 * Two per second is the granularity that matters for the common case — a
 * short clip whose hook frame is a second or two in. The CEILING is what
 * bounds the cost: 48 tiles is 48 seeked ffmpeg runs no matter whether the
 * source is 30 seconds or 30 minutes, so a long video gets coarser frames
 * rather than a longer job.
 */
export const FILMSTRIP_FRAMES_PER_SECOND = 2;
export const FILMSTRIP_MIN_FRAMES = 8;
export const FILMSTRIP_MAX_FRAMES = 48;

/** Content type of the sprite we upload. */
export const FILMSTRIP_CONTENT_TYPE = "image/jpeg";

export interface FilmstripLayout {
  /** True duration, from ffprobe. Never a guess and never a fallback. */
  readonly durationMs: number;
  /** Number of tiles in the sprite. */
  readonly frames: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Round up to the nearest even number — ffmpeg's scalers want even dimensions. */
function even(value: number): number {
  return value % 2 === 0 ? value : value + 1;
}

/** How many tiles a video of this length gets. */
export function filmstripFrameCount(durationMs: number): number {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return FILMSTRIP_MIN_FRAMES;
  const wanted = Math.round((durationMs / 1000) * FILMSTRIP_FRAMES_PER_SECOND);
  return clamp(wanted, FILMSTRIP_MIN_FRAMES, FILMSTRIP_MAX_FRAMES);
}

/**
 * The millisecond offset each tile shows.
 *
 * Sampled at the MIDDLE of each tile's slice (`i + 0.5`) rather than at its
 * start. The first frame of a video is very often black or a fade-in, and the
 * last timestamp of a video is past the last decodable frame on some
 * containers; sampling the middle avoids handing the creator a black tile at
 * either end of the track.
 *
 * This array is the picker's ONLY notion of time: the slider indexes it, the
 * timestamp under the slider formats the value at that index, and that same
 * value is what gets saved. There is no second scale that can disagree.
 */
export function filmstripOffsetsMs(durationMs: number, frames: number): number[] {
  const offsets: number[] = [];
  for (let i = 0; i < frames; i++) {
    offsets.push(Math.round(((i + 0.5) * durationMs) / frames));
  }
  return offsets;
}

/** The tile box every still is scaled-and-padded into, from the source's shape. */
export function filmstripTileSize(
  sourceWidth: number,
  sourceHeight: number,
): { width: number; height: number } {
  const height = FILMSTRIP_TILE_HEIGHT;
  const ratio =
    Number.isFinite(sourceWidth) &&
    Number.isFinite(sourceHeight) &&
    sourceWidth > 0 &&
    sourceHeight > 0
      ? sourceWidth / sourceHeight
      : 9 / 16;
  const width = clamp(
    even(Math.round(height * ratio)),
    FILMSTRIP_MIN_TILE_WIDTH,
    FILMSTRIP_MAX_TILE_WIDTH,
  );
  return { width, height };
}

/** Prefix that every filmstrip for one video shares. One LIST answers "ready?". */
export function filmstripPrefix(userId: string, videoId: string): string {
  return `filmstrips/${userId}/${videoId}.`;
}

/**
 * The bucket key. Built from the SERVER's own ids and its own ffprobe reading,
 * never from a request — the same rule `coverStoragePath` follows, so there is
 * no client-controlled operand for a key validator to check.
 */
export function filmstripStoragePath(
  userId: string,
  videoId: string,
  layout: FilmstripLayout,
): string {
  return `${filmstripPrefix(userId, videoId)}${Math.round(layout.durationMs)}.${layout.frames}.jpg`;
}

const KEY_TAIL = /\.(\d+)\.(\d+)\.jpg$/;

/**
 * Read the layout back out of a key. Returns null for anything that does not
 * match the exact shape, so a stray object under the prefix can never be
 * mistaken for a filmstrip and hand the picker a made-up duration.
 */
export function parseFilmstripKey(key: string): FilmstripLayout | null {
  const match = KEY_TAIL.exec(key);
  if (!match) return null;
  const durationMs = Number(match[1]);
  const frames = Number(match[2]);
  if (!Number.isFinite(durationMs) || durationMs <= 0) return null;
  if (!Number.isFinite(frames) || frames <= 0) return null;
  return { durationMs, frames };
}

/**
 * The tile that best matches a previously saved `coverFrameMs`, so reopening
 * the picker lands on the frame the creator actually chose.
 */
export function nearestFilmstripIndex(offsetsMs: number[], ms: number): number {
  let best = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let i = 0; i < offsetsMs.length; i++) {
    const distance = Math.abs(offsetsMs[i] - ms);
    if (distance < bestDistance) {
      best = i;
      bestDistance = distance;
    }
  }
  return best;
}

// ─── ffprobe reading ────────────────────────────────────────────────────────

interface ProbeStream {
  codec_type?: unknown;
  codec_name?: unknown;
  width?: unknown;
  height?: unknown;
  duration?: unknown;
}

/** What the job needs out of an ffprobe report, and nothing else. */
export interface FilmstripProbe {
  readonly durationMs: number | null;
  readonly width: number | null;
  readonly height: number | null;
  readonly codecName: string | null;
}

function numberOrNull(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Project `ffprobe -show_format -show_streams` JSON onto what we use. Every
 * field is optional in ffprobe's output and a missing one must degrade the
 * answer, never throw — the caller turns "no video stream" or "no duration"
 * into the picker's refusal state, which is a decision, not a crash.
 */
export function parseFilmstripProbe(raw: unknown): FilmstripProbe {
  const root = (raw ?? {}) as { format?: { duration?: unknown }; streams?: unknown };
  const streams = Array.isArray(root.streams) ? (root.streams as ProbeStream[]) : [];
  const video = streams.find((s) => s?.codec_type === "video") ?? null;
  return {
    durationMs: (() => {
      const seconds =
        numberOrNull(root.format?.duration) ?? numberOrNull(video?.duration);
      return seconds === null ? null : Math.round(seconds * 1000);
    })(),
    width: video ? numberOrNull(video.width) : null,
    height: video ? numberOrNull(video.height) : null,
    codecName:
      video && typeof video.codec_name === "string" ? video.codec_name : null,
  };
}

// ─── ffmpeg argument builders (pure, so they are testable without spawning) ──

export function buildProbeArgs(url: string): string[] {
  return [
    "-v",
    "error",
    "-print_format",
    "json",
    "-show_format",
    "-show_streams",
    url,
  ];
}

/**
 * One still, at one timestamp.
 *
 * `-ss` sits BEFORE `-i` deliberately: that is an INPUT seek, which makes
 * ffmpeg jump to the keyframe rather than decode from byte zero. `url` is a
 * LOCAL path — never a URL (see "Why the source is DOWNLOADED first"). Moving it after `-i` would turn every tile into a
 * full decode of the preceding video and is the single easiest way to make
 * this job unaffordable.
 */
export function buildFrameArgs(args: {
  url: string;
  atMs: number;
  tileWidth: number;
  tileHeight: number;
  outputPath: string;
}): string[] {
  const { url, atMs, tileWidth, tileHeight, outputPath } = args;
  const filter =
    `scale=${tileWidth}:${tileHeight}:force_original_aspect_ratio=decrease,` +
    `pad=${tileWidth}:${tileHeight}:(ow-iw)/2:(oh-ih)/2:color=0x101010`;
  return [
    "-hide_banner",
    "-loglevel",
    "error",
    "-ss",
    (atMs / 1000).toFixed(3),
    "-i",
    url,
    "-frames:v",
    "1",
    "-vf",
    filter,
    "-q:v",
    "4",
    "-y",
    outputPath,
  ];
}

/** Glue the stills into one horizontal sprite. */
export function buildTileArgs(args: {
  inputPattern: string;
  frames: number;
  outputPath: string;
}): string[] {
  return [
    "-hide_banner",
    "-loglevel",
    "error",
    "-start_number",
    "0",
    "-i",
    args.inputPattern,
    "-vf",
    `tile=${args.frames}x1`,
    "-frames:v",
    "1",
    "-q:v",
    "5",
    "-y",
    args.outputPath,
  ];
}

/** `f-000.jpg` … `f-047.jpg`, matching `buildTileArgs`' `%03d` pattern. */
export function frameFileName(index: number): string {
  return `f-${String(index).padStart(3, "0")}.jpg`;
}

export const FRAME_FILE_PATTERN = "f-%03d.jpg";

// ─── The job ────────────────────────────────────────────────────────────────

export interface FilmstripJobData {
  readonly videoId: string;
  /** How many times the route has re-queued this video after a failed render.
   *  Absent on a first ask. See `FILMSTRIP_MAX_RERUNS`. */
  readonly reruns?: number;
}

/**
 * The ceiling on copying the source to local disk, body included. Uploads are
 * capped at 500 MB (lib/videos/upload-limits.ts), so five minutes is a
 * ~1.7 MB/s floor: past it the read is stalled, not slow, and the job must
 * throw and give its worker slot back.
 */
export const SOURCE_DOWNLOAD_TIMEOUT_MS = 5 * 60_000;

export interface FilmstripDeps {
  readVideo(videoId: string): Promise<{
    userId: string;
    storagePath: string;
    durationSec: number | null;
  } | null>;
  /** Copy the source object to a local path. ffmpeg never gets a URL — see
   *  "Why the source is DOWNLOADED first" above. */
  downloadSource(storagePath: string, localPath: string): Promise<void>;
  probe(input: string): Promise<unknown>;
  runFfmpeg(args: string[]): Promise<void>;
  uploadLocalFile(
    key: string,
    localPath: string,
    contentType: string,
  ): Promise<void>;
  /** Correct `Video.durationSec` when ffprobe disagrees with the stored value. */
  setDurationSec(videoId: string, seconds: number): Promise<void>;
  makeTempDir(): Promise<string>;
  removeTempDir(dir: string): Promise<void>;
  joinPath(dir: string, name: string): string;
}

export type FilmstripOutcome =
  | { ok: true; key: string; durationMs: number; frames: number }
  /**
   * TERMINAL. The source has no usable video stream, no readable duration,
   * or its bytes are gone from the bucket,
   * so no number of retries produces a filmstrip. Returned rather than thrown
   * precisely so BullMQ marks the job COMPLETE and the route can read this
   * verdict and show the creator a refusal instead of an eternal spinner.
   */
  | {
      ok: false;
      reason: "no-video-stream" | "no-duration" | "missing-video" | "missing-source";
    };

/**
 * Run `limit` promises at a time over `items`.
 *
 * Bounded on purpose. 48 concurrent ffmpeg processes each opening its own
 * HTTPS connection to the bucket is a good way to make one creator's picker
 * take the whole worker down; four keeps the job a few seconds without
 * pretending the container has infinite cores.
 */
async function mapWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      await fn(items[index], index);
    }
  });
  await Promise.all(runners);
}

export const FILMSTRIP_FRAME_CONCURRENCY = 4;

export async function runFilmstripJob(
  data: FilmstripJobData,
  deps: FilmstripDeps,
): Promise<FilmstripOutcome> {
  const video = await deps.readVideo(data.videoId);
  if (!video) return { ok: false, reason: "missing-video" };

  const dir = await deps.makeTempDir();
  try {
    const url = deps.joinPath(dir, "source");
    try {
      await deps.downloadSource(video.storagePath, url);
    } catch (err) {
      // The bytes are gone: no retry can bring them back. Anything else (a
      // download that broke off) throws on and is retried.
      if ((err as { name?: unknown } | null)?.name === "NoSuchKey") {
        return { ok: false, reason: "missing-source" };
      }
      throw err;
    }

    // A source ffprobe cannot open at all throws here, which is an INFRA-shaped
    // failure (a download that broke off) and is allowed to retry. A source it
    // CAN open but which has no video stream is a media verdict, and that
    // returns terminally two lines below.
    const probe = parseFilmstripProbe(await deps.probe(url));
    if (probe.width === null || probe.height === null) {
      return { ok: false, reason: "no-video-stream" };
    }
    if (probe.durationMs === null) {
      return { ok: false, reason: "no-duration" };
    }

    const durationMs = probe.durationMs;
    const frames = filmstripFrameCount(durationMs);
    const offsets = filmstripOffsetsMs(durationMs, frames);
    const tile = filmstripTileSize(probe.width, probe.height);

    await mapWithConcurrency(
      offsets,
      FILMSTRIP_FRAME_CONCURRENCY,
      async (atMs, index) => {
        await deps.runFfmpeg(
          buildFrameArgs({
            url,
            atMs,
            tileWidth: tile.width,
            tileHeight: tile.height,
            outputPath: deps.joinPath(dir, frameFileName(index)),
          }),
        );
      },
    );

    const spritePath = deps.joinPath(dir, "strip.jpg");
    await deps.runFfmpeg(
      buildTileArgs({
        inputPattern: deps.joinPath(dir, FRAME_FILE_PATTERN),
        frames,
        outputPath: spritePath,
      }),
    );

    const key = filmstripStoragePath(video.userId, data.videoId, {
      durationMs,
      frames,
    });
    await deps.uploadLocalFile(key, spritePath, FILMSTRIP_CONTENT_TYPE);

    // ffprobe just read the truth off the file. `Video.durationSec` is what the
    // cover route range-checks a chosen frame against, and a stale or null
    // value there would reject a perfectly good late frame with "That frame is
    // past the end of the video". Correct it while we know better.
    //
    // BEST EFFORT, and that is load-bearing. The sprite is already in the
    // bucket by this line; throwing here would fail a job whose whole output
    // succeeded, and the retry would re-render all 48 frames to write one
    // number. Found live: this write threw and discarded a good filmstrip.
    const seconds = durationMs / 1000;
    if (
      video.durationSec === null ||
      Math.abs(video.durationSec - seconds) > 0.5
    ) {
      await deps.setDurationSec(data.videoId, seconds).catch((err) => {
        console.error("[filmstrip] durationSec write failed (ignored):", err);
      });
    }

    return { ok: true, key, durationMs, frames };
  } finally {
    await deps.removeTempDir(dir).catch(() => {});
  }
}
