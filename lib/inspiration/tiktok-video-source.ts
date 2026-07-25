/**
 * TikTok byte source for the inspiration video mirror — yt-dlp as the download
 * engine, not as a URL resolver.
 *
 * ## Why yt-dlp downloads the bytes itself
 *
 * The obvious cheap design is "ask yt-dlp for the media URL, then `fetch()` it
 * like we do for Instagram". That does not work. Measured 2026-07-24 against the
 * PINNED prod binary (yt-dlp 2026.07.04, `worker/scrape.ts#YT_DLP_VERSION`) from
 * a clean residential IP: `--dump-single-json` succeeds (5/5 exit 0, real
 * `id`/`ext`/`duration`/`formats[]`), but a plain `fetch()` of the `url` it
 * hands back returns **HTTP 403 with `content-type: text/html`**. TikTok binds
 * that play address to the requesting session/headers, so it is worthless to
 * anyone but yt-dlp itself. The bytes therefore have to come out of the
 * subprocess — we hand yt-dlp an output path and read the file it wrote.
 *
 * That is also why this module cannot live behind `mirrorVideoToStorage`'s
 * fetch seam: there is no URL we are allowed to GET.
 *
 * ## Why h264 is forced
 *
 * TikTok serves BOTH h264 and h265 renditions of the same post (format ids look
 * like `h264_540p_428260` and `bytevc1_540p_597402`; `bytevc1` IS h265). h265
 * does not play in most browsers, so mirroring one would produce an object that
 * downloads fine and then shows a black `<video>`. Format choice is made HERE,
 * in TypeScript, from the pre-flight JSON — see {@link selectH264FormatId}.
 *
 * ## Terminal vs ambiguous failure
 *
 * Two measured failure shapes matter and they are NOT the same:
 *
 *   - A TikTok **photo/slideshow** post exposes exactly one format, `m4a` with
 *     `vcodec: "none"`. There is no video to mirror, ever. TERMINAL.
 *   - A missing/deleted post errors with
 *     `ERROR: [TikTok] <id>: Your IP address is blocked from accessing this post`
 *     — and that message is **byte-identical** for a genuinely deleted post and
 *     for a real datacenter-IP block. It is therefore NOT safe to treat as
 *     permanent. AMBIGUOUS, retryable.
 *
 * {@link isTerminalTikTokFailure} is the single place that distinction lives, so
 * the worker cannot get it wrong by hand.
 *
 * ## Boundary
 *
 * Spawns a subprocess, so this module must NEVER end up in the Next.js bundle
 * graph. `lib/inspiration/video-mirror.ts` reaches it through a lazy
 * `await import()` for exactly that reason — importing this file is a
 * worker-side act.
 */
import { execFile, execSync } from "child_process";
import { existsSync } from "fs";
import {
  readFile as fsReadFile,
  readdir as fsReaddir,
  stat as fsStat,
  unlink as fsUnlink,
} from "fs/promises";
import { randomUUID } from "crypto";
import os from "os";
import path from "path";
import { getYtDlpProxyArg } from "@/lib/scrape/fetch-single-video";
import {
  MIRROR_MAX_BYTES,
  MIRROR_FETCH_TIMEOUT_MS,
} from "@/lib/inspiration/video-mirror";

/** Why a TikTok byte fetch produced no usable file. */
export type TikTokFetchFailureReason =
  /** TERMINAL: photo/slideshow post — audio-only, there is no video stream. */
  | "no-video-stream"
  /** AMBIGUOUS: deleted post OR IP block. Indistinguishable. Retryable. */
  | "extract-failed"
  | "too-large"
  | "timeout"
  | "download-failed"
  | "binary-missing";

export type TikTokFetchResult =
  | {
      readonly status: "downloaded";
      readonly buffer: Buffer;
      readonly contentType: string;
    }
  | {
      readonly status: "failed";
      readonly reason: TikTokFetchFailureReason;
      readonly detail?: string;
    };

/**
 * True ONLY for `no-video-stream` — the one reason a retry can never help.
 *
 * Everything else, INCLUDING `extract-failed`, is retryable on purpose: see the
 * module doc on why "Your IP address is blocked" cannot be read as "this post is
 * gone". Getting this wrong in the pessimistic direction (marking a live video
 * permanently dead because Railway's IP was throttled for an hour) is far more
 * expensive than one wasted retry.
 */
export function isTerminalTikTokFailure(
  reason: TikTokFetchFailureReason,
): boolean {
  return reason === "no-video-stream";
}

export interface TikTokFetchDeps {
  /** Injectable subprocess seam so tests NEVER spawn a binary. */
  readonly runYtDlp?: (
    args: readonly string[],
  ) => Promise<{ code: number; stdout: string; stderr: string }>;
  readonly readFile?: (path: string) => Promise<Buffer>;
  /**
   * Size of the downloaded file, read WITHOUT loading it into memory. The byte
   * cap is enforced from this, so an oversized file is rejected before it can
   * OOM the worker — see the download step in {@link downloadTikTokVideo}.
   */
  readonly statFile?: (path: string) => Promise<{ size: number }>;
  /**
   * Names (not paths) in `dir` beginning with `prefix`. Used to find whatever
   * yt-dlp ACTUALLY wrote, which is not always the `-o` template we asked for.
   */
  readonly listTempFiles?: (dir: string, prefix: string) => Promise<string[]>;
  readonly cleanup?: (path: string) => Promise<void>;
  readonly logger?: { warn: (m: string) => void; log: (m: string) => void };
}

const CONSOLE_LOGGER = {
  warn: (m: string) => console.warn(m),
  log: (m: string) => console.log(m),
};

/** Everything we mirror from TikTok is progressive mp4. */
const TIKTOK_MIRROR_CONTENT_TYPE = "video/mp4";

/**
 * Exit code the default runner reports when it had to KILL yt-dlp for running
 * past {@link MIRROR_FETCH_TIMEOUT_MS}. 124 is the conventional GNU `timeout`
 * code; the seam only carries `{code, stdout, stderr}`, so a sentinel code is
 * how a kill is distinguished from yt-dlp's own exit 1.
 */
const YT_DLP_TIMEOUT_EXIT_CODE = 124;

/** `--dump-single-json` for a TikTok post is a few hundred KB at worst. */
const YT_DLP_MAX_BUFFER_BYTES = 20 * 1024 * 1024;

/**
 * Flags shared by both invocations.
 *
 * `--no-playlist` matters: a bare `https://www.tiktok.com/@user` would otherwise
 * enumerate the whole profile.
 */
const BASE_ARGS: readonly string[] = [
  "--no-warnings",
  "--no-playlist",
  "--no-progress",
];

/**
 * Format selector used ONLY when the pre-flight JSON gave us no usable
 * `formats[]` to choose from (see {@link selectH264FormatId} for the normal
 * path, which passes an exact `format_id` instead).
 *
 * Deliberately whitelist-shaped rather than blacklist-shaped: every branch
 * demands a codec we know decodes in a browser, so an unrecognized future codec
 * is skipped rather than silently mirrored. `vcodec` for TikTok formats is
 * reported by yt-dlp as the bare family name (`h264` / `h265`), while other
 * extractors report RFC 6381 strings (`avc1.640028`) — both spellings are
 * covered, which is why a naive `[vcodec^=avc1]` filter is NOT enough here.
 */
const FALLBACK_FORMAT_SELECTOR =
  "b[vcodec^=h264]/b[vcodec^=avc]/bv*[vcodec^=h264]/bv*[vcodec^=avc]";

/** Sort hint for the fallback selector: h264 first, then the smallest file. */
const FALLBACK_FORMAT_SORT = "vcodec:h264,+size";

interface YtDlpRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Resolve the yt-dlp binary path — PATH first, then the `/tmp` fallback.
 *
 * Byte-for-byte the same convention as `worker/scrape.ts#ytDlpBinary()`, which
 * installs the pinned release to `/usr/local/bin` and falls back to `/tmp` when
 * the container filesystem is read-only. Returning `null` (rather than throwing)
 * is what lets a worker with no binary report `binary-missing` and retry later
 * instead of crashing the job.
 */
function resolveYtDlpBinary(): string | null {
  try {
    execSync("which yt-dlp", { stdio: "ignore" });
    return "yt-dlp";
  } catch {
    return existsSync("/tmp/yt-dlp") ? "/tmp/yt-dlp" : null;
  }
}

/**
 * Default subprocess runner.
 *
 * `execFile` with an ARGUMENT ARRAY, never a shell string — `pageUrl` is
 * attacker-influenced data that came off a Redis job payload, and the array form
 * is the injection guard (same posture as
 * `lib/scrape/fetch-single-video.ts#fetchViaYtDlp`).
 *
 * Never rejects: a non-zero exit is data, not an exception, so every caller path
 * goes through the same classifier.
 */
function makeExecFileRunner(
  binary: string,
): (args: readonly string[]) => Promise<YtDlpRun> {
  return (args) =>
    new Promise<YtDlpRun>((resolve) => {
      execFile(
        binary,
        [...args],
        {
          maxBuffer: YT_DLP_MAX_BUFFER_BYTES,
          timeout: MIRROR_FETCH_TIMEOUT_MS,
          killSignal: "SIGKILL",
        },
        (err, stdout, stderr) => {
          const out = stdout ?? "";
          const errOut = stderr ?? "";
          if (!err) return resolve({ code: 0, stdout: out, stderr: errOut });

          // `execFile`'s callback error is typed as plain `Error`, but at
          // runtime it carries `code` (a number for a normal non-zero exit, a
          // string like "ENOENT" when the spawn itself failed), plus `killed` /
          // `signal` when the `timeout` option fired.
          const e = err as Error & {
            code?: number | string;
            killed?: boolean;
            signal?: string | null;
          };
          // `timeout` expiring makes execFile kill the child; that is the ONLY
          // way `killed` is set here, so it maps straight to our sentinel.
          const timedOut = e.killed === true || Boolean(e.signal);
          if (timedOut) {
            return resolve({
              code: YT_DLP_TIMEOUT_EXIT_CODE,
              stdout: out,
              stderr: errOut,
            });
          }
          // `code` is a number for a normal non-zero exit and a string
          // (e.g. "ENOENT") when the binary itself could not be spawned.
          const code = typeof e.code === "number" ? e.code : 1;
          const detail = typeof e.code === "string" ? `${e.code}: ` : "";
          return resolve({
            code: code === 0 ? 1 : code,
            stdout: out,
            stderr: `${errOut}${detail}${e.message ?? ""}`,
          });
        },
      );
    });
}

// ─── yt-dlp JSON shape (only the fields we actually read) ───────────────────

interface YtDlpFormat {
  readonly format_id?: unknown;
  readonly vcodec?: unknown;
  readonly acodec?: unknown;
  readonly ext?: unknown;
  readonly filesize?: unknown;
  readonly filesize_approx?: unknown;
}

interface YtDlpProbe {
  readonly formats?: unknown;
  readonly vcodec?: unknown;
}

function asString(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

function formatSize(f: YtDlpFormat): number {
  const exact = typeof f.filesize === "number" ? f.filesize : null;
  const approx =
    typeof f.filesize_approx === "number" ? f.filesize_approx : null;
  // Unknown size sorts LAST rather than first — an unmeasurable format is a
  // worse pick than a measurable one of any size.
  return exact ?? approx ?? Number.POSITIVE_INFINITY;
}

/** yt-dlp spells TikTok h264 as `h264`; other extractors use `avc1.*`. */
function isH264(vcodec: string): boolean {
  const v = vcodec.toLowerCase();
  return v.startsWith("h264") || v.startsWith("avc");
}

/**
 * Pick the exact `format_id` to download, or null when the probe gave us
 * nothing usable to choose from.
 *
 * ## Why the choice is made here and not in a `-f` filter string
 *
 * yt-dlp's filter grammar would have to express "h264 but not h265" as a
 * negation, and the natural spelling everyone reaches for —
 * `best[ext=mp4][vcodec!*=bytevc1]` — is WRONG against this extractor: yt-dlp
 * reports TikTok's h265 renditions with `vcodec: "h265"`, so `bytevc1` appears
 * only in the *format id*, never in the field being filtered, and the h265
 * rendition sails straight through. Choosing in TypeScript from the probe JSON
 * is both correct and directly testable.
 *
 * ## Verified against the real format list measured 2026-07-24
 *
 *   h264_540p_428260    3,653,333 B   vcodec h264
 *   h264_540p_1043261   8,899,673 B   vcodec h264
 *   bytevc1_540p_597402 5,096,214 B   vcodec h265
 *   bytevc1_720p_716944 6,115,982 B   vcodec h265
 *
 * The two `bytevc1_*` entries are dropped by {@link isH264} (their `vcodec` is
 * `h265`, which starts with neither `h264` nor `avc`) — note that this is the
 * ONLY step that saves us, and it is a whitelist, so the 720p h265 rendition
 * cannot win on being the highest resolution. Of the two survivors both are
 * muxed mp4 at the same 540p, so the size tie-break decides and we get
 * `h264_540p_428260` at 3.65 MB: the same picture as the 8.9 MB rendition at
 * a quarter of the storage. For an audio-only photo post every entry has
 * `vcodec: "none"`, no candidate survives, and this returns null — which the
 * caller has already turned into a TERMINAL `no-video-stream` before it ever
 * gets here.
 */
function selectH264FormatId(formats: readonly YtDlpFormat[]): string | null {
  const candidates = formats
    .map((f) => {
      const id = asString(f.format_id);
      const vcodec = asString(f.vcodec);
      if (!id || !vcodec || vcodec === "none" || !isH264(vcodec)) return null;
      const acodec = asString(f.acodec);
      return {
        id,
        // Muxed first: a video-only rendition would mirror a silent clip.
        silent: acodec === null || acodec === "none" ? 1 : 0,
        notMp4: asString(f.ext) === "mp4" ? 0 : 1,
        size: formatSize(f),
      };
    })
    .filter((c): c is NonNullable<typeof c> => c !== null);

  if (candidates.length === 0) return null;

  candidates.sort(
    (a, b) => a.silent - b.silent || a.notMp4 - b.notMp4 || a.size - b.size,
  );
  return candidates[0].id;
}

/**
 * True when the probe proves there is no video stream at all — i.e. a
 * photo/slideshow post, whose only format is `m4a` with `vcodec: "none"`.
 *
 * Deliberately conservative: a format whose `vcodec` is absent or non-string
 * counts as "unknown", and a single unknown is enough to say NOT audio-only.
 * This predicate is the trigger for a TERMINAL verdict, so a false positive
 * would permanently blacklist a perfectly good video — the asymmetry is worth
 * the occasional wasted download attempt.
 */
function isAudioOnly(formats: readonly YtDlpFormat[]): boolean {
  if (formats.length === 0) return false;
  return formats.every((f) => asString(f.vcodec) === "none");
}

/**
 * POSITIVE evidence, from the probe alone, that this post carries no video:
 * at least one format explicitly said `vcodec: "none"`, and NOT ONE reported a
 * real video codec. Formats with an absent/non-string `vcodec` are ignored —
 * they prove nothing in either direction.
 *
 * ## Why this exists separately from {@link isAudioOnly}
 *
 * This is the ONLY thing allowed to turn yt-dlp's "Requested format is not
 * available" into a TERMINAL `no-video-stream` verdict, and the bar has to be
 * evidence we actually saw rather than evidence we merely lack. The previous
 * rule was "the probe didn't show a video stream", which is unsound: a probe
 * that returns NO `formats[]` at all satisfies it, and that is the exact same
 * condition that makes {@link selectH264FormatId} return null and sends the
 * download through {@link FALLBACK_FORMAT_SELECTOR}. A perfectly good h264 post
 * whose probe happened to omit `formats` — then failed the whitelist selector
 * for any transient reason — got permanently blacklisted.
 *
 * `isAudioOnly` stays stricter (every format known and `none`) because it fires
 * PRE-download, on probe evidence alone. This predicate is weaker on purpose:
 * it is only ever consulted alongside yt-dlp's own "no format available"
 * verdict, and the two together are what make the terminal call sound. The
 * fully-known audio-only shape never reaches here — `isAudioOnly` short-circuits
 * it before any download is attempted — so in practice this covers the partial
 * shape (some `vcodec: "none"`, the rest unknown).
 */
function probeProvesAudioOnly(formats: readonly YtDlpFormat[]): boolean {
  let sawExplicitNone = false;
  for (const f of formats) {
    const vcodec = asString(f.vcodec);
    if (vcodec === null) continue;
    if (vcodec === "none") {
      sawExplicitNone = true;
      continue;
    }
    return false;
  }
  return sawExplicitNone;
}

// ─── Failure classification ─────────────────────────────────────────────────

/**
 * yt-dlp's abort message when `--max-filesize` is exceeded. Checked BEFORE the
 * "no format" pattern on purpose — depending on where the ceiling bites, an
 * oversized file can surface either as an abort or as the selected format being
 * skipped, and misreading the latter as `no-video-stream` would permanently
 * blacklist a video whose only sin is being big.
 */
const TOO_LARGE_RE = /max-?filesize|larger than/i;
const NO_FORMAT_RE = /requested format (?:is )?not available|no video formats/i;
const EXTRACTOR_RE =
  /ip address is blocked|unable to extract|unable to download webpage|video (?:is )?(?:not available|unavailable)|unsupported url|private|removed|does not exist/i;

function classifyDownloadFailure(
  run: YtDlpRun,
  probeProvedAudioOnly: boolean,
): TikTokFetchFailureReason {
  if (run.code === YT_DLP_TIMEOUT_EXIT_CODE) return "timeout";
  const stderr = run.stderr ?? "";
  if (TOO_LARGE_RE.test(stderr)) return "too-large";
  if (NO_FORMAT_RE.test(stderr)) {
    // TERMINAL only on POSITIVE evidence — the probe itself showed audio-only
    // formats and nothing else (see `probeProvesAudioOnly`). Absence of
    // evidence is NOT evidence: an empty/unusable `formats[]` is exactly what
    // routes the download through the fallback selector in the first place, so
    // reading "no format available" as "photo post" would permanently
    // blacklist a real h264 video whose probe merely came back thin.
    return probeProvedAudioOnly ? "no-video-stream" : "download-failed";
  }
  if (EXTRACTOR_RE.test(stderr)) return "extract-failed";
  return "download-failed";
}

function truncate(detail: string): string {
  return detail.trim().slice(0, 200);
}

/**
 * Every temp path this job could possibly be responsible for: the `-o` template
 * we asked for, PLUS anything else in the temp dir sharing our unique prefix.
 *
 * The second half is the point. yt-dlp does not always honor the extension in
 * `-o` — a remux/merge picks its own container — so a job can exit 0 having
 * written `<prefix>.mkv` while we only ever unlinked `<prefix>.mp4`. That file
 * then lives on the Railway worker's disk forever, which is the failure the
 * `finally` block was written to prevent in the first place. The prefix is a
 * per-call UUID, so this can never sweep up another job's file.
 *
 * Never throws: a readdir failure must not mask the real result, and the
 * templated path is unlinked either way.
 */
async function resolveTempArtifacts(
  outPath: string,
  dir: string,
  prefix: string,
  list: (dir: string, prefix: string) => Promise<string[]>,
): Promise<string[]> {
  const paths = new Set<string>([outPath]);
  try {
    for (const name of await list(dir, prefix)) {
      if (name.startsWith(prefix)) paths.add(path.join(dir, name));
    }
  } catch {
    // Swallowed on purpose — see above.
  }
  return [...paths];
}

/**
 * Download one TikTok post's video bytes.
 *
 * Never throws — every failure mode is a typed `failed` result so the caller
 * decides what to record. Runs yt-dlp TWICE by design:
 *
 *   1. `--dump-single-json` to learn the format list. This is what makes an
 *      audio-only photo post detectable BEFORE we try (and fail) to download it,
 *      and what lets us name an exact h264 `format_id` on the second call.
 *   2. the real download to a unique temp path, which is `stat`ed, read back and
 *      unlinked.
 *
 * Every temp file this job wrote is unlinked in a `finally` on EVERY path,
 * including failures — a Railway worker that leaks a few MB per doomed job
 * fills its disk in a day. "Every temp file" is deliberate and not the same as
 * "the path we asked for": see {@link resolveTempArtifacts}.
 */
export async function downloadTikTokVideo(
  pageUrl: string,
  deps: TikTokFetchDeps = {},
): Promise<TikTokFetchResult> {
  const logger = deps.logger ?? CONSOLE_LOGGER;
  const readFile = deps.readFile ?? ((p: string) => fsReadFile(p));
  const statFile =
    deps.statFile ?? (async (p: string) => ({ size: (await fsStat(p)).size }));
  const listTempFiles =
    deps.listTempFiles ??
    (async (dir: string, prefix: string) =>
      (await fsReaddir(dir)).filter((n) => n.startsWith(prefix)));
  const cleanup = deps.cleanup ?? ((p: string) => fsUnlink(p));

  // Binary resolution is skipped entirely when the subprocess seam is injected:
  // the seam REPLACES the binary, so a test machine without yt-dlp is not a
  // failure. Only the real runner needs a real binary.
  let run = deps.runYtDlp;
  if (!run) {
    const binary = resolveYtDlpBinary();
    if (!binary) {
      logger.warn(
        "[tiktok-video-source] yt-dlp not found on PATH or /tmp — cannot mirror",
      );
      return { status: "failed", reason: "binary-missing" };
    }
    run = makeExecFileRunner(binary);
  }

  const proxyArgs = getYtDlpProxyArg();
  const outDir = os.tmpdir();
  const outPrefix = `tiktok-mirror-${randomUUID()}`;
  const outPath = path.join(outDir, `${outPrefix}.mp4`);

  try {
    // ── 1. Pre-flight probe ──
    // `--` terminates option parsing: `pageUrl` is attacker-influenced data off
    // a Redis job payload, and without the terminator a url beginning with `-`
    // would be read by yt-dlp as a FLAG rather than as the extraction target.
    // The argument-array form (never a shell string) stops shell injection; the
    // terminator stops argument injection. Both invocations need it.
    const probe = await run([
      ...BASE_ARGS,
      ...proxyArgs,
      "--dump-single-json",
      "--",
      pageUrl,
    ]);

    if (probe.code !== 0) {
      if (probe.code === YT_DLP_TIMEOUT_EXIT_CODE) {
        return { status: "failed", reason: "timeout", detail: "probe timed out" };
      }
      // Every extraction failure lands here, including the deleted-vs-blocked
      // ambiguity. Ambiguous means RETRYABLE — see the module doc.
      const detail = truncate(probe.stderr || `exit ${probe.code}`);
      logger.warn(`[tiktok-video-source] probe failed for ${pageUrl}: ${detail}`);
      return { status: "failed", reason: "extract-failed", detail };
    }

    let parsed: YtDlpProbe;
    try {
      parsed = JSON.parse(probe.stdout.trim()) as YtDlpProbe;
    } catch (err) {
      const detail = truncate(err instanceof Error ? err.message : String(err));
      logger.warn(
        `[tiktok-video-source] probe JSON unparseable for ${pageUrl}: ${detail}`,
      );
      return { status: "failed", reason: "extract-failed", detail };
    }

    const formats: YtDlpFormat[] = Array.isArray(parsed.formats)
      ? (parsed.formats as YtDlpFormat[])
      : [];

    if (isAudioOnly(formats)) {
      logger.warn(
        `[tiktok-video-source] ${pageUrl} is a photo/slideshow post (audio-only) — nothing to mirror`,
      );
      return {
        status: "failed",
        reason: "no-video-stream",
        detail: "all formats report vcodec=none",
      };
    }

    const formatId = selectH264FormatId(formats);
    // The ONLY input allowed to make a later "Requested format is not
    // available" TERMINAL. Positive evidence only — see `probeProvesAudioOnly`.
    // An all-h265 post therefore still fails loudly as `download-failed`
    // (retryable) rather than quietly mirroring an unplayable h265 file, and a
    // post whose probe listed no formats at all stays retryable too.
    const probeProvedAudioOnly = probeProvesAudioOnly(formats);

    // ── 2. Download ──
    const selectorArgs = formatId
      ? ["-f", formatId]
      : ["-f", FALLBACK_FORMAT_SELECTOR, "-S", FALLBACK_FORMAT_SORT];

    const download = await run([
      ...BASE_ARGS,
      ...proxyArgs,
      // Write straight to the final path so a failure never strands a `.part`
      // sibling that our single-path cleanup would miss.
      "--no-part",
      // Server-side ceiling. Layer one of two — the buffer length is re-checked
      // below, same two-layer posture as `readCappedBody`.
      "--max-filesize",
      String(MIRROR_MAX_BYTES),
      ...selectorArgs,
      "-o",
      outPath,
      // See the probe invocation above — `--` is the argument-injection guard.
      "--",
      pageUrl,
    ]);

    if (download.code !== 0) {
      const reason = classifyDownloadFailure(download, probeProvedAudioOnly);
      const detail = truncate(download.stderr || `exit ${download.code}`);
      logger.warn(
        `[tiktok-video-source] download failed (${reason}) for ${pageUrl}: ${detail}`,
      );
      return { status: "failed", reason, detail };
    }

    // ── 3. Size gate, BEFORE the file is loaded into memory ──
    // `--max-filesize` is layer one but can be bypassed whenever the server
    // declares no length, so the real size has to be re-checked. Checking it by
    // reading the file first and measuring the Buffer would defeat the purpose:
    // a 4 GB file would already be resident before we could object, which is
    // precisely the worker OOM that `video-mirror.ts#readCappedBody` streams to
    // avoid on the Instagram side. `stat` costs one syscall and bounds the read
    // BEFORE it happens.
    let size: number;
    try {
      size = (await statFile(outPath)).size;
    } catch (err) {
      // yt-dlp exited 0 but wrote nothing at the path we asked for — e.g. it
      // chose a different container extension than our template implied.
      // Whatever it DID write is still cleaned up by the `finally` below.
      const detail = truncate(err instanceof Error ? err.message : String(err));
      logger.warn(
        `[tiktok-video-source] output unreadable for ${pageUrl}: ${detail}`,
      );
      return { status: "failed", reason: "download-failed", detail };
    }

    if (size === 0) {
      return {
        status: "failed",
        reason: "download-failed",
        detail: "empty output file",
      };
    }
    if (size > MIRROR_MAX_BYTES) {
      logger.warn(
        `[tiktok-video-source] ${pageUrl} wrote ${size} bytes, over the cap — not reading it`,
      );
      return { status: "failed", reason: "too-large", detail: String(size) };
    }

    let buffer: Buffer;
    try {
      buffer = await readFile(outPath);
    } catch (err) {
      const detail = truncate(err instanceof Error ? err.message : String(err));
      logger.warn(
        `[tiktok-video-source] output unreadable for ${pageUrl}: ${detail}`,
      );
      return { status: "failed", reason: "download-failed", detail };
    }

    // Belt and braces: the bytes we actually hold are the bytes we are about to
    // hand on, and they are what the caller uploads. A `stat` that raced the
    // writer (or under-reported for any reason) must not become an oversized
    // upload.
    if (buffer.length === 0) {
      return {
        status: "failed",
        reason: "download-failed",
        detail: "empty output file",
      };
    }
    if (buffer.length > MIRROR_MAX_BYTES) {
      return {
        status: "failed",
        reason: "too-large",
        detail: String(buffer.length),
      };
    }

    logger.log(
      `[tiktok-video-source] downloaded ${pageUrl} (${buffer.length} bytes, format=${
        formatId ?? FALLBACK_FORMAT_SELECTOR
      })`,
    );
    return {
      status: "downloaded",
      buffer,
      contentType: TIKTOK_MIRROR_CONTENT_TYPE,
    };
  } finally {
    // Unconditional, and every unlink's failure is swallowed: an unlink of a
    // file that was never created (every pre-download failure path) is
    // expected, and a cleanup error must never mask the real result. Sweeps
    // the whole prefix, not just the `-o` template — see
    // `resolveTempArtifacts` for why those differ.
    const artifacts = await resolveTempArtifacts(
      outPath,
      outDir,
      outPrefix,
      listTempFiles,
    );
    for (const artifact of artifacts) {
      await Promise.resolve(cleanup(artifact)).catch(() => {});
    }
  }
}
