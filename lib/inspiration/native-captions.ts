/**
 * Native-caption rung — the transcript the PLATFORM already produced.
 *
 * ## Why this exists
 *
 * Transcription used to mean: download the media (2.2–6.0 s), then send it to
 * Groq Whisper (0.4–0.9 s). Measured on the worker 2026-09-01:
 * `[transcribe] timing … rung=yt-dlp bytes=200082 downloadMs=2232 asrMs=378
 * totalMs=3086`. Both halves are avoidable whenever the platform has ALREADY
 * run its own ASR and serves the result as a public WebVTT file — TikTok does
 * (`video.subtitleInfos`, `Source: "ASR"`) and YouTube does (auto-subs, via
 * yt-dlp). A hit here is a ~2 KB text fetch: no media download, no Groq call,
 * and — the part that compounds — no ASR budget spent at all, so the shared
 * daily ceiling stretches roughly twice as far.
 *
 * Instagram has no such track; a pasted reel always falls through.
 *
 * ## The contract every caller depends on
 *
 * NEVER throws and NEVER blocks: absent captions, an expired URL, a network
 * error, a missing key, an exhausted budget — all resolve to `null`, and the
 * caller drops to the existing download rungs unchanged. Roughly half of
 * sampled TikToks have no track (`subtitleInfos: []`), so "absent" is the
 * COMMON path, not an error path.
 */
import { execFile } from "child_process";
import { mkdtemp, readdir, readFile, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import {
  fetchTikTokCaptionTrackUrl,
  type TikTokCaptionTrack,
} from "@/lib/scrape/tiktok-inspiration";

/**
 * Hard cap on a caption file. Real tracks measured 274–2113 bytes; 2 MB is
 * ~1000x the largest observed and still small enough that a wrong URL (a
 * mis-served media file) can never be buffered into memory here.
 */
export const MAX_CAPTION_BYTES = 2 * 1024 * 1024;

/** `00:00:02.820 --> 00:00:04.341` (and the SRT `,` millisecond variant). */
const CUE_TIMING_RE =
  /^\s*\d{1,2}:\d{2}(:\d{2})?[.,]\d{1,3}\s*-->\s*\d{1,2}:\d{2}(:\d{2})?[.,]\d{1,3}/;

/**
 * Turn a WebVTT / SRT caption file into a plain transcript.
 *
 * Drops the `WEBVTT` header and any `NOTE` / `STYLE` / `REGION` block, cue
 * numbers, cue timing lines (with their `align:`/`position:` settings), and
 * inline markup (`<c>`, `<00:00:01.000>`, `<v Speaker>`).
 *
 * Collapses CONSECUTIVE duplicate lines. YouTube's auto-subs are "rolling":
 * each cue repeats the previous cue's last line so the caption scrolls, which
 * would otherwise double every word in the transcript. Only consecutive
 * repeats are removed — a line genuinely said twice later in the video
 * survives.
 *
 * Returns "" when nothing readable is left, which callers treat as a miss.
 */
export function parseCaptionTranscript(raw: string): string {
  const lines: string[] = [];
  let skippingBlock = false;

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();

    if (line === "") {
      skippingBlock = false;
      continue;
    }
    if (skippingBlock) continue;

    // Block headers whose whole block is metadata, not speech.
    if (/^(NOTE|STYLE|REGION)\b/.test(line)) {
      skippingBlock = true;
      continue;
    }
    if (/^WEBVTT\b/.test(line)) continue;
    if (CUE_TIMING_RE.test(line)) continue;
    // A bare integer on its own line is an SRT cue number (or a VTT cue id).
    if (/^\d+$/.test(line)) continue;
    // yt-dlp's VTT preamble: `Kind: captions`, `Language: en`,
    // `X-TIMESTAMP-MAP=LOCAL:...`. Anchored to those exact keys so a real
    // spoken line that happens to start with a word and a colon survives.
    if (/^(Kind|Language|X-TIMESTAMP-MAP)\b\s*[:=]/.test(line)) continue;

    const text = line
      // `<00:00:01.000>` karaoke timings and `<c.colorE5E5E5>` / `</c>` tags.
      .replace(/<[^>]*>/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!text) continue;
    if (lines[lines.length - 1] === text) continue; // rolling-caption repeat
    lines.push(text);
  }

  return lines.join(" ").trim();
}

/** `https://www.tiktok.com/@user/video/7681…` → `7681…`. */
export function tikTokVideoIdFromUrl(url: string): string | null {
  const m = /tiktok\.com\/[^?#]*\/video\/(\d{5,})/.exec(url);
  return m?.[1] ?? null;
}

/** True for a youtube.com / youtu.be watch or shorts URL. */
export function isYouTubeUrl(url: string): boolean {
  return /(^|\/\/)([^/]*\.)?(youtube\.com|youtu\.be)\//.test(url);
}

/**
 * Download a caption file over plain HTTP. Size-capped, HTML-rejecting, and
 * null on every failure — the same "no usable bytes" discipline
 * `downloadMediaBytes` applies to media.
 */
async function fetchCaptionText(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { redirect: "follow" });
    if (!res.ok) return null;
    const contentType = res.headers.get("content-type") || "";
    if (contentType.includes("text/html")) return null;
    const declared = Number(res.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > MAX_CAPTION_BYTES) return null;
    const text = await res.text();
    if (text.length > MAX_CAPTION_BYTES) return null;
    return text;
  } catch {
    return null;
  }
}

/**
 * TikTok's own ASR track, already transcribed. One plan-wide tiktok-api23
 * call plus one CDN GET; zero download-quota, zero Groq.
 */
async function tikTokCaptionTranscript(postUrl: string): Promise<string | null> {
  const apiKey = process.env.RAPIDAPI_KEY;
  if (!apiKey) return null;
  const videoId = tikTokVideoIdFromUrl(postUrl);
  if (!videoId) return null;

  let track: TikTokCaptionTrack | null = null;
  try {
    track = await fetchTikTokCaptionTrackUrl(videoId, apiKey);
  } catch {
    return null; // the accessor already swallows, this is belt-and-braces
  }
  if (!track) return null;

  const raw = await fetchCaptionText(track.url);
  if (!raw) return null;
  return parseCaptionTranscript(raw) || null;
}

/**
 * YouTube's auto-subs, via yt-dlp `--write-auto-subs --skip-download`. WORKER
 * ONLY — Vercel has no yt-dlp binary, so the route passes `allowYtDlp: false`
 * and this is never reached there.
 *
 * `--skip-download` is what makes it cheap: it fetches the subtitle track and
 * nothing else, so there is no media transfer at all.
 */
async function youTubeCaptionTranscript(postUrl: string): Promise<string | null> {
  // Same binary-location fallback as lib/transcription.ts's yt-dlp callers.
  for (const binary of ["yt-dlp", "/tmp/yt-dlp"]) {
    let dir: string | null = null;
    try {
      dir = await mkdtemp(join(tmpdir(), "rt-captions-"));
      const outTemplate = join(dir, "sub");
      const ran = await new Promise<boolean>((resolve) => {
        execFile(
          binary,
          [
            "--skip-download",
            "--write-auto-subs",
            "--write-subs",
            "--sub-format",
            "vtt",
            "--sub-langs",
            "en.*,en,-live_chat",
            "--no-playlist",
            "--no-warnings",
            "--no-progress",
            "-o",
            outTemplate,
            postUrl,
          ],
          { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 },
          (err) => resolve(!err),
        );
      });
      if (!ran) continue;

      const files = (await readdir(dir)).filter((f) => f.endsWith(".vtt"));
      if (files.length === 0) continue;
      const raw = await readFile(join(dir, files[0]), "utf8");
      const transcript = parseCaptionTranscript(raw);
      if (transcript) return transcript;
    } catch {
      // try the next candidate / give up
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }
  return null;
}

/**
 * The rung itself: a platform-provided transcript for `postUrl`, or null.
 *
 * @param allowYtDlp whether the yt-dlp binary can exist on this runtime.
 *   FALSE on Vercel (there is no binary — a spawn there is a guaranteed
 *   `ENOENT` and pure latency), true on the Railway worker and locally.
 */
export async function fetchNativeCaptionTranscript(
  postUrl: string,
  { allowYtDlp }: { allowYtDlp: boolean },
): Promise<string | null> {
  if (!postUrl) return null;
  if (tikTokVideoIdFromUrl(postUrl)) return tikTokCaptionTranscript(postUrl);
  if (allowYtDlp && isYouTubeUrl(postUrl)) return youTubeCaptionTranscript(postUrl);
  // Instagram (and anything else) exposes no caption track — fall through.
  return null;
}
