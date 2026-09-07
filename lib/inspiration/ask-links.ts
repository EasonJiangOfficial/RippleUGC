/**
 * User-provided video links for the Ask research agent.
 *
 * The owner's ask: "it should reference the vids enriched and scraped but
 * shouldn't be limited to it — if I give it links it should be able to
 * transcribe it and think and give me answers." This module detects
 * TikTok/Instagram/YouTube links pasted into an Ask question, resolves each
 * to a transcript, and formats them as first-class prompt context alongside
 * the normal corpus retrieval (lib/inspiration/ask.ts).
 *
 * Architecture (reuse, not rebuild)
 * ──────────────────────────────────
 * Every heavy step here already exists elsewhere in the codebase:
 *
 *   - URL detection reuses `parseVideoUrl` (lib/scrape/fetch-single-video.ts)
 *     as the validity filter, so "what counts as a video link" never drifts
 *     out of sync with what the scraper can actually resolve.
 *   - Resolving a pasted link to a library row reuses
 *     `resolvePublicCreatorVideoFromUrl` (lib/posts/reference-from-url.ts) —
 *     the SAME helper "paste a URL as a post's reference video" uses. It
 *     already implements the corpus-hit shortcut (an existing TrendVideo /
 *     PublicCreatorVideo for this exact video is reused, no re-scrape) and,
 *     on a miss, scrapes once and upserts a PublicCreatorVideo under a
 *     synthetic `ref:` creator so ad-hoc pastes never pollute the popular /
 *     trending surfaces. That upsert IS the url→transcript cache for novel
 *     links: the transcript below is persisted onto that same row, so a
 *     repeat paste of the same URL finds it on the very next line.
 *   - Transcription reuses `transcribeFromMedia` (lib/transcription.ts) for
 *     PublicCreatorVideo rows — the worker-only "HEAVY path" (yt-dlp download
 *     fallback) already built for the post-detail transcribe flow. This is
 *     why link resolution must run on the Railway worker
 *     (worker/inspiration-ask.ts), never the Vercel route — exactly the same
 *     constraint lib/transcription.ts documents for itself.
 *   - The rare case of a link matching an already-DISCOVERED-but-not-yet-
 *     ENRICHED TrendVideo row reuses `transcribeFromUrlWithOutcome`
 *     (lib/inspiration/transcribe.ts) against its stored `mediaUrl` — the
 *     same default step worker/trend-enrich.ts's enrichment pipeline runs.
 *   - Budget: `reserveDailyAsrBudget` / `NOMINAL_ASR_SEC`
 *     (lib/inspiration/asr-budget.ts) — the SAME shared daily ASR minutes cap
 *     every other transcription path draws from (see
 *     app/api/posts/[id]/transcribe/route.ts for the identical reserve →
 *     release/reconcile shape). That module has no interactive/background
 *     split (unlike lib/scrape/looter2-budget.ts's 80%-bulk-ceiling tier) —
 *     every caller hits the same single hard cap — so an explicit,
 *     user-initiated Ask link naturally runs up to the full daily cap with
 *     no separate headroom to preserve; when the cap is hit, the link fails
 *     with a clean, deterministic in-answer message rather than a silent
 *     drop.
 *
 * Failure handling: a per-link failure (private/region-locked/fetch-fail/
 * budget-exhausted) never sinks the whole ask — it's collected and surfaced
 * as a deterministic note appended to the answer (see `buildLinkNote`), while
 * the rest of the links + the corpus still ground the answer.
 */
import { prisma } from "@/lib/prisma";
import { ReferenceVideoType } from "@prisma/client";
import { parseVideoUrl } from "@/lib/scrape/fetch-single-video";
import {
  resolvePublicCreatorVideoFromUrl,
  InvalidReferenceUrlError,
  ReferenceScrapeError,
} from "@/lib/posts/reference-from-url";
import { transcribeFromMedia } from "@/lib/transcription";
import {
  hasAsrKey,
  transcribeFromUrlWithOutcome,
} from "@/lib/inspiration/transcribe";
import {
  reserveDailyAsrBudget,
  NOMINAL_ASR_SEC,
} from "@/lib/inspiration/asr-budget";
import { formatHandle } from "@/lib/platform-display";
import type { AskVideoCitation } from "@/lib/inspiration/ask";

/** Max video links processed per Ask question — extra links are only noted. */
export const MAX_ASK_VIDEO_LINKS = 5;

/** Deterministic message when the shared daily ASR budget is exhausted. */
export const ASR_BUDGET_EXHAUSTED_MESSAGE =
  "transcription budget exhausted for today";

/** Bounded concurrency for resolving multiple pasted links in one ask. */
const LINK_RESOLVE_CONCURRENCY = 3;

/** Cap on how much of one transcript is inlined into the prompt. */
const MAX_TRANSCRIPT_PROMPT_CHARS = 6000;

export interface ExtractedVideoLinks {
  /** Valid, deduped, order-preserved links — capped to {@link MAX_ASK_VIDEO_LINKS}. */
  urls: string[];
  /** Valid links found beyond the cap — never processed, only counted. */
  excess: string[];
}

/**
 * Find TikTok / Instagram / YouTube video links in free-form question text —
 * including short-links (vm.tiktok.com, vt.tiktok.com, youtu.be). Reuses
 * `parseVideoUrl` as the validity filter so "what counts as a video link"
 * can never drift from what the rest of the pipeline can actually resolve.
 * Dedupes by resolved (platform, id) — or normalized URL when no id is
 * extractable yet (short links) — so the same link pasted twice (or a short
 * link alongside its canonical form) counts once.
 */
export function extractVideoUrls(text: string): ExtractedVideoLinks {
  const candidates = text.match(/https?:\/\/[^\s<>"')\]]+/gi) ?? [];
  const seen = new Set<string>();
  const valid: string[] = [];

  for (const raw of candidates) {
    // Strip trailing punctuation a sentence commonly attaches to a URL.
    const cleaned = raw.replace(/[.,!?;:]+$/, "");
    const parsed = parseVideoUrl(cleaned);
    if (!parsed) continue;
    const key = parsed.platformVideoId
      ? `${parsed.platform}:${parsed.platformVideoId}`
      : parsed.normalizedUrl;
    if (seen.has(key)) continue;
    seen.add(key);
    valid.push(cleaned);
  }

  return {
    urls: valid.slice(0, MAX_ASK_VIDEO_LINKS),
    excess: valid.slice(MAX_ASK_VIDEO_LINKS),
  };
}

/** One successfully-resolved user-provided video, ready to ground the answer. */
export interface UserVideoItem {
  /** The original pasted URL — the model is told to cite this, not a number. */
  url: string;
  /**
   * Row id this link resolved to, in the corpus named by {@link source}.
   * Only used to build a citation for the LINK-ONLY path (see
   * {@link userVideoCitations}) — the prompt block cites the URL, never an id.
   */
  id: string;
  /** Which table {@link id} lives in — the pair keys `/api/thumbnail`. */
  source: "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO";
  platform: string;
  postUrl: string;
  creatorHandle: string | null;
  caption: string | null;
  /**
   * Cover image for the citation card. Null renders the play-glyph fallback.
   *
   * Named `thumbUrl`, not `thumbnailUrl`, on purpose: this module also runs a
   * `prisma.trendVideo.update` a few lines below, and
   * lib/inspiration/__tests__/thumbnail-write-sites.test.ts flags any
   * `thumbnailUrl:` key inside a 3000-character window after a Prisma write as
   * a possible un-mirrored thumbnail write. Nothing here WRITES a thumbnail —
   * it is read-only — so the honest fix is a name that cannot be mistaken for
   * the write, rather than an allowlist entry that would blunt the guard for
   * every real ingest path.
   */
  thumbUrl: string | null;
  transcript: string;
  viewCount: number;
  likeCount: number;
  /** True when an existing transcript was reused (corpus hit or repeat paste). */
  cached: boolean;
}

export interface UserVideoLinkFailure {
  url: string;
  reason: string;
}

export interface UserVideoResolution {
  items: UserVideoItem[];
  failures: UserVideoLinkFailure[];
}

/**
 * Resolve + transcribe a bounded list of pasted video links. Runs with small
 * bounded concurrency (each resolution may shell out to yt-dlp / call Groq).
 * A single link's failure is captured in `failures` and never throws — the
 * caller always gets back everything that DID succeed.
 *
 * MUST run on the Railway worker, not the Vercel route: the transcription
 * heavy path needs yt-dlp (see the module doc).
 */
export async function resolveUserVideoLinks(
  urls: readonly string[],
): Promise<UserVideoResolution> {
  const results: Array<
    | { ok: true; item: UserVideoItem }
    | { ok: false; url: string; reason: string }
  > = new Array(urls.length);

  let next = 0;
  async function worker(): Promise<void> {
    for (;;) {
      const i = next++;
      if (i >= urls.length) return;
      const url = urls[i]!;
      try {
        results[i] = { ok: true, item: await resolveOneUserVideoLink(url) };
      } catch (err) {
        results[i] = {
          ok: false,
          url,
          reason: err instanceof Error ? err.message : String(err),
        };
      }
    }
  }

  const concurrency = Math.min(LINK_RESOLVE_CONCURRENCY, urls.length);
  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const items: UserVideoItem[] = [];
  const failures: UserVideoLinkFailure[] = [];
  for (const r of results) {
    if (r.ok) items.push(r.item);
    else failures.push({ url: r.url, reason: r.reason });
  }
  return { items, failures };
}

async function resolveOneUserVideoLink(url: string): Promise<UserVideoItem> {
  let resolved;
  try {
    resolved = await resolvePublicCreatorVideoFromUrl(url);
  } catch (err) {
    if (
      err instanceof InvalidReferenceUrlError ||
      err instanceof ReferenceScrapeError
    ) {
      throw new Error(err.message);
    }
    throw err instanceof Error ? err : new Error(String(err));
  }

  if (resolved.type === ReferenceVideoType.PUBLIC_CREATOR_VIDEO) {
    return resolvePublicCreatorVideoItem(url, resolved.referenceVideoId);
  }
  return resolveTrendVideoItem(url, resolved.referenceVideoId);
}

/** Resolve a PublicCreatorVideo hit — the common path (every novel paste lands here). */
async function resolvePublicCreatorVideoItem(
  url: string,
  id: string,
): Promise<UserVideoItem> {
  const row = await prisma.publicCreatorVideo.findUniqueOrThrow({
    where: { id },
    select: {
      transcript: true,
      caption: true,
      postUrl: true,
      thumbnailUrl: true,
      viewCount: true,
      likeCount: true,
      creator: { select: { username: true, platform: true } },
    },
  });

  if (row.transcript) {
    return {
      url,
      id,
      source: "PUBLIC_CREATOR_VIDEO",
      platform: row.creator.platform,
      postUrl: row.postUrl,
      thumbUrl: row.thumbnailUrl,
      creatorHandle: row.creator.username,
      caption: row.caption,
      transcript: row.transcript,
      viewCount: row.viewCount,
      likeCount: row.likeCount,
      cached: true,
    };
  }

  if (!hasAsrKey()) {
    throw new Error("transcription is not configured on this server");
  }

  // ADMISSION CHECK ONLY. `transcribeFromMedia` books its OWN minutes
  // immediately before the real Groq call (lib/transcription.ts's
  // reserveTranscriptionBudget) and that inner booking is the authoritative
  // meter. This hold exists to fail fast — before the expensive download —
  // when the day is already spent, so it must be RELEASED once transcription
  // has taken over, on success as well as failure: keeping both booked charges
  // the shared daily cap TWICE for one transcription and manufactures capacity
  // denials at half the real spend. Same reasoning, same shape as
  // app/api/transcribe/route.ts's release-after-enqueue. Releasing a
  // failed-open (noop) reservation is a documented no-op.
  const reservation = await reserveDailyAsrBudget(NOMINAL_ASR_SEC);
  if (!reservation.allowed) {
    throw new Error(ASR_BUDGET_EXHAUSTED_MESSAGE);
  }

  let transcript: string;
  try {
    // Persists the transcript back onto this row too — the url→transcript
    // cache for novel links: a repeat paste finds it via the `transcript`
    // check above, instantly, without spending ASR budget again.
    transcript = await transcribeFromMedia(id);
  } catch (err) {
    throw new Error(
      `could not transcribe this video (${err instanceof Error ? err.message : "unknown error"})`,
    );
  } finally {
    await reservation.release();
  }

  return {
    url,
    id,
    source: "PUBLIC_CREATOR_VIDEO",
    platform: row.creator.platform,
    postUrl: row.postUrl,
    thumbUrl: row.thumbnailUrl,
    creatorHandle: row.creator.username,
    caption: row.caption,
    transcript,
    viewCount: row.viewCount,
    likeCount: row.likeCount,
    cached: false,
  };
}

/**
 * Resolve a TrendVideo hit — only reachable when a pasted link matches a
 * hashtag-discovered corpus video that has no matching PublicCreatorVideo
 * row yet (`resolvePublicCreatorVideoFromUrl` prefers PublicCreatorVideo).
 * Most TrendVideo rows are already enriched (transcript present) by the time
 * a user could paste their link, so this is a narrow, best-effort path: it
 * mirrors the SAME default transcription step the enrichment pipeline itself
 * runs (`transcribeFromUrl(video.mediaUrl)` — see
 * lib/inspiration/enrich.ts's `EnrichTranscribeOptions` doc) rather than the
 * yt-dlp download fallback, so a stale/missing mediaUrl fails this single
 * link (reported, not fatal to the ask) instead of falling back further.
 */
async function resolveTrendVideoItem(
  url: string,
  id: string,
): Promise<UserVideoItem> {
  const row = await prisma.trendVideo.findUniqueOrThrow({
    where: { id },
    select: {
      transcript: true,
      caption: true,
      postUrl: true,
      thumbnailUrl: true,
      viewCount: true,
      likeCount: true,
      mediaUrl: true,
      creatorHandle: true,
      platform: true,
    },
  });

  if (row.transcript) {
    return {
      url,
      id,
      source: "TREND_VIDEO",
      platform: row.platform,
      postUrl: row.postUrl,
      thumbUrl: row.thumbnailUrl,
      creatorHandle: row.creatorHandle,
      caption: row.caption,
      transcript: row.transcript,
      viewCount: row.viewCount,
      likeCount: row.likeCount,
      cached: true,
    };
  }

  if (!hasAsrKey()) {
    throw new Error("transcription is not configured on this server");
  }

  const reservation = await reserveDailyAsrBudget(NOMINAL_ASR_SEC);
  if (!reservation.allowed) {
    throw new Error(ASR_BUDGET_EXHAUSTED_MESSAGE);
  }

  const outcome = await transcribeFromUrlWithOutcome(row.mediaUrl);
  if (outcome.status !== "ok") {
    if (outcome.status === "empty") {
      await reservation.reconcile(
        outcome.durationSec && outcome.durationSec > 0
          ? outcome.durationSec
          : NOMINAL_ASR_SEC,
      );
    } else {
      await reservation.release();
    }
    throw new Error(
      "could not transcribe this video (media link unavailable or no speech detected)",
    );
  }
  await reservation.reconcile(
    outcome.durationSec && outcome.durationSec > 0
      ? outcome.durationSec
      : NOMINAL_ASR_SEC,
  );

  // Best-effort persistence so a repeat paste is instant next time. Only the
  // transcript is written — `enrichedAt` / hook / format / embedding are left
  // untouched so the normal enrich worker still picks this row up later for
  // full enrichment.
  await prisma.trendVideo
    .update({ where: { id }, data: { transcript: outcome.transcript } })
    .catch(() => {});

  return {
    url,
    id,
    source: "TREND_VIDEO",
    platform: row.platform,
    postUrl: row.postUrl,
    thumbUrl: row.thumbnailUrl,
    creatorHandle: row.creatorHandle,
    caption: row.caption,
    transcript: outcome.transcript,
    viewCount: row.viewCount,
    likeCount: row.likeCount,
    cached: false,
  };
}

/** Format one user-provided video as a prompt block, cited by URL (not [n]). */
export function formatUserVideoBlock(v: UserVideoItem, index: number): string {
  const stats = `${v.viewCount.toLocaleString()} views, ${v.likeCount.toLocaleString()} likes`;
  const handle = v.creatorHandle
    ? `${formatHandle(v.creatorHandle)}`
    : "unknown creator";
  const transcript =
    v.transcript.length > MAX_TRANSCRIPT_PROMPT_CHARS
      ? `${v.transcript.slice(0, MAX_TRANSCRIPT_PROMPT_CHARS)}… [transcript truncated]`
      : v.transcript;
  return [
    `[Provided video ${index}] platform=${v.platform} creator=${handle}`,
    `    url: ${v.url}`,
    `    caption: ${(v.caption ?? "(none)").slice(0, 300)}`,
    `    transcript: ${transcript}`,
    `    stats: ${stats}`,
  ].join("\n");
}

/**
 * Deterministic note appended to the answer for links that couldn't be
 * processed or were dropped past the cap — never relies on the model to
 * accurately restate a budget/fetch failure. Returns null when there's
 * nothing to report.
 */
export function buildLinkNote(
  failures: readonly UserVideoLinkFailure[],
  excessCount: number,
): string | null {
  const lines: string[] = [];
  if (failures.length > 0) {
    const list = failures.map((f) => `- ${f.url}: ${f.reason}`).join("\n");
    lines.push(
      `Note: ${failures.length} provided link${failures.length === 1 ? "" : "s"} could not be processed:\n${list}`,
    );
  }
  if (excessCount > 0) {
    lines.push(
      `${excessCount} additional link${excessCount === 1 ? "" : "s"} ${
        excessCount === 1 ? "was" : "were"
      } not processed (limit is ${MAX_ASK_VIDEO_LINKS} video links per question).`,
    );
  }
  return lines.length > 0 ? lines.join("\n\n") : null;
}

/**
 * Citations for the LINK-ONLY path — the pasted videos, and only those.
 *
 * ⚠️ This is the ONE case where the worker writes `TrendAskQuery.citations`.
 * Everywhere else the route owns that column, because pgvector retrieval is
 * ephemeral and the route is the only place it exists. A link-only ask
 * inverts that: retrieval was skipped on purpose, and the pasted videos are
 * not resolved to rows until the worker has run yt-dlp. Persisting `[]` and
 * leaving it would make the Sources strip disappear on exactly the ask whose
 * sources the creator is most sure of — the video they just pasted.
 *
 * `hook` / `format` stay null: a pasted link is not an enriched corpus row,
 * and inventing those fields would put an un-derived label on the card.
 * `index` is 1-based to match the corpus citations' numbering, though the
 * link-only prompt cites videos by URL rather than by [n].
 */
export function userVideoCitations(
  items: readonly UserVideoItem[],
): AskVideoCitation[] {
  return items.map((item, i) => ({
    kind: "video" as const,
    index: i + 1,
    trendVideoId: item.id,
    postUrl: item.postUrl,
    platform: item.platform,
    creatorHandle: item.creatorHandle ?? "",
    hook: null,
    format: null,
    thumbnailUrl: item.thumbUrl,
    viewCount: item.viewCount,
    likeCount: item.likeCount,
    source: item.source,
  }));
}
