/**
 * lib/discord/trending/backfill.ts — the one-off "post everything from the
 * past" run behind scripts/discord-backfill-inspiration.ts.
 *
 * Owner, 2026-09-27: "also for all the past formats and viral vids can u
 * backfill and put them in there?"
 *
 * SOURCE SET
 *   Formats: listPublishedTrendingFormats() — exactly what the daily digest
 *     and the Inspiration page list — minus every format this feed already
 *     has in a SENT or CLAIMED DiscordFormatDigest row (daily or backfill).
 *     Posted oldest trendingSince first, packed up to 10 per embed and under
 *     Discord's 6,000-char embed cap.
 *   Videos: the trending feed's own filters with NO recency window, NO 60/300
 *     caps and NO per-creator diversification: TrendVideo rows from a
 *     currently popular creator + PublicCreatorVideo rows of an isPopular
 *     creator, both thumbnailDeadAt IS NULL. Keyed by mediaKeyFromUrl (null
 *     key = excluded, same as select.ts), TrendVideo wins a shared key (same
 *     as the feed), minus this feed's DiscordTrendDelivery rows. Posted
 *     best-first: viewCount desc.
 *
 * LEDGERS (nothing posted twice, by this run, a re-run, or the daily drop)
 *   Videos claim a DiscordTrendDelivery row (the daily drop's own key) and
 *   are delivered by the worker's runDeliveryLoop — the same code path.
 *   Format batches claim a DiscordFormatDigest row with a NEGATIVE day
 *   (-1, -2, ...). The @@unique([feedConfigId, day]) makes a concurrent run
 *   collide and re-read; the daily digest treats SENT day < 0 rows as posted
 *   forever (formats-digest.ts).
 */
import { mediaKeyFromUrl } from "@/lib/inspiration/media-key";
import type { TrendingFormatView } from "@/lib/inspiration/trending-formats";
import type { DiscordEmbed, DiscordResult } from "@/lib/discord/rest";
import { buildFormatsDigestEmbed } from "./formats-digest";
import type { ClaimInput } from "./deliver";

/** Pace: one Discord message every ~2s, well under 5 msgs / 5s per channel. */
export const BACKFILL_PACE_MS = 2_000;
/** Groq whisper-large-v3-turbo — lib/groq-transcription.ts:32 ("$0.04/audio-hour"). */
export const GROQ_USD_PER_AUDIO_HOUR = 0.04;
/** No duration column exists; the ASR budget reserves this per clip too
 *  (lib/inspiration/asr-budget.ts NOMINAL_ASR_SEC). */
export const NOMINAL_ASR_MINUTES_PER_VIDEO = 1;
/** Discord caps: 10 embeds/fields-per-batch we allow, 6,000 chars per embed. */
const MAX_FORMATS_PER_MESSAGE = 10;
const MAX_EMBED_CHARS = 5_800;
const TRANSCRIPT_CHUNK_CHARS = 2_000; // chunk.ts MAX_DISCORD_MESSAGE_LENGTH

export interface BackfillFeed {
  readonly id: string;
  readonly channelId: string;
  readonly enabled: boolean;
  readonly blockedAt: Date | null;
}

export interface VideoCandidate {
  readonly sourceType: ClaimInput["sourceType"];
  readonly sourceId: string;
  readonly postUrl: string;
  readonly viewCount: number;
  /** Length of a transcript we already hold (row or TranscriptCache), else null. */
  readonly transcriptChars: number | null;
}

export interface DeliveryOutcome {
  readonly status: string;
  readonly nextAttemptAt: Date | null;
  /** Discord calls this delivery made (embed + thread + chunks). */
  readonly messagesSent: number;
}

export interface FormatLedgerRow {
  readonly id: string;
  readonly day: number;
  readonly status: string;
  readonly formatIds: string[];
}

export interface BackfillDeps {
  readonly trendingDropsEnabled: () => Promise<boolean>;
  /** All platform feeds (brandId null). Exactly one is required to execute. */
  readonly platformFeeds: () => Promise<BackfillFeed[]>;
  readonly botToken: () => string | null;
  readonly listFormats: () => Promise<TrendingFormatView[]>;
  readonly formatLedger: {
    list(feedConfigId: string): Promise<FormatLedgerRow[]>;
    /** Throws `{ code: "P2002" }` when (feedConfigId, day) is taken. */
    create(data: { feedConfigId: string; day: number; formatIds: string[] }): Promise<{ id: string }>;
    update(id: string, data: Record<string, unknown>): Promise<void>;
  };
  readonly postEmbed: (
    botToken: string,
    channelId: string,
    embed: DiscordEmbed,
  ) => Promise<DiscordResult<{ id: string }>>;
  readonly listVideoCandidates: () => Promise<VideoCandidate[]>;
  readonly findDeliveredMediaIdentities: (feedConfigId: string, keys: string[]) => Promise<Set<string>>;
  /** claimTrendDelivery — false when another caller holds the slot. */
  readonly claimVideo: (input: ClaimInput) => Promise<{ claimed: true; deliveryId: string } | { claimed: false }>;
  /** Drive one claimed row through worker/trending-drops.ts runDeliveryLoop. */
  readonly deliver: (deliveryId: string) => Promise<DeliveryOutcome>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => Date;
  readonly log: (line: string) => void;
}

export interface BackfillOptions {
  readonly execute: boolean;
  readonly noTranscripts: boolean;
  /** Post at most this many videos (best-first). Formats are never limited. */
  readonly limit: number | null;
  readonly inspirationUrl: string;
}

export interface BackfillReport {
  readonly refused: string[];
  readonly formats: number;
  readonly formatMessages: number;
  readonly videos: number;
  readonly videosWithTranscript: number;
  readonly videosNeedingAsr: number;
  readonly estimatedMessages: number;
  readonly estimatedMinutes: number;
  readonly estimatedAsrMinutes: number;
  readonly estimatedAsrUsd: number;
  readonly formatsPosted: number;
  readonly videosPosted: number;
  readonly stoppedEarly: string | null;
}

function embedChars(e: DiscordEmbed): number {
  return (
    (e.title?.length ?? 0) +
    (e.description?.length ?? 0) +
    (e.footer?.text.length ?? 0) +
    (e.fields ?? []).reduce((n, f) => n + f.name.length + f.value.length, 0)
  );
}

function backfillEmbed(formats: readonly TrendingFormatView[], inspirationUrl: string): DiscordEmbed {
  return { ...buildFormatsDigestEmbed(formats, inspirationUrl), title: "Viral formats from the library" };
}

/** Pure: pack formats, in order, into messages of ≤10 that fit one embed. */
export function packFormatBatches(
  formats: readonly TrendingFormatView[],
  inspirationUrl: string,
): TrendingFormatView[][] {
  const batches: TrendingFormatView[][] = [];
  let cur: TrendingFormatView[] = [];
  for (const f of formats) {
    const next = [...cur, f];
    if (cur.length > 0 && (next.length > MAX_FORMATS_PER_MESSAGE || embedChars(backfillEmbed(next, inspirationUrl)) > MAX_EMBED_CHARS)) {
      batches.push(cur);
      cur = [f];
    } else {
      cur = next;
    }
  }
  if (cur.length > 0) batches.push(cur);
  return batches;
}

function postedFormatIds(rows: readonly FormatLedgerRow[]): Set<string> {
  return new Set(rows.filter((r) => r.status === "SENT" || r.status === "CLAIMED").flatMap((r) => r.formatIds));
}

function oldestFirst(formats: readonly TrendingFormatView[]): TrendingFormatView[] {
  return [...formats].sort((a, b) => a.trendingSince.localeCompare(b.trendingSince) || a.id.localeCompare(b.id));
}

/** Pure: dedupe by media identity (TrendVideo wins), drop unkeyable, best-first. */
export function rankVideoCandidates(
  candidates: readonly VideoCandidate[],
): { candidate: VideoCandidate; mediaIdentity: string }[] {
  const byKey = new Map<string, VideoCandidate>();
  for (const c of candidates) {
    const key = mediaKeyFromUrl(c.postUrl)?.key;
    if (!key) continue;
    const prev = byKey.get(key);
    if (!prev || (prev.sourceType !== "TREND_VIDEO" && c.sourceType === "TREND_VIDEO")) byKey.set(key, c);
  }
  return [...byKey.entries()]
    .map(([mediaIdentity, candidate]) => ({ candidate, mediaIdentity }))
    .sort((a, b) => b.candidate.viewCount - a.candidate.viewCount || a.mediaIdentity.localeCompare(b.mediaIdentity));
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "P2002";
}

const LEDGER_IN_CHUNK = 5_000;

export async function runInspirationBackfill(opts: BackfillOptions, deps: BackfillDeps): Promise<BackfillReport> {
  // ── Preconditions ─────────────────────────────────────────────────────
  const refused: string[] = [];
  const feeds = await deps.platformFeeds();
  const feed = feeds.length === 1 ? feeds[0] : null;
  if (feeds.length === 0) refused.push("no platform DiscordTrendingFeedConfig row (brandId null) exists");
  if (feeds.length > 1) refused.push(`${feeds.length} platform feed rows exist; expected exactly one`);
  if (feed && !feed.enabled) refused.push("the platform feed row is disabled");
  if (feed?.blockedAt) refused.push("the platform feed row is blocked (blockedAt set)");
  if (!(await deps.trendingDropsEnabled())) refused.push("SiteSettings.trendingDropsEnabled is false");
  const botToken = deps.botToken();
  if (!botToken) refused.push("Discord bot connection is not configured");

  // ── Formats ───────────────────────────────────────────────────────────
  const allFormats = oldestFirst(await deps.listFormats());
  const ledger = feed ? await deps.formatLedger.list(feed.id) : [];
  const pendingFormats = allFormats.filter((f) => !postedFormatIds(ledger).has(f.id));
  const formatBatches = packFormatBatches(pendingFormats, opts.inspirationUrl);

  // ── Videos ────────────────────────────────────────────────────────────
  const ranked = rankVideoCandidates(await deps.listVideoCandidates());
  const delivered = new Set<string>();
  if (feed) {
    for (let i = 0; i < ranked.length; i += LEDGER_IN_CHUNK) {
      const keys = ranked.slice(i, i + LEDGER_IN_CHUNK).map((r) => r.mediaIdentity);
      for (const k of await deps.findDeliveredMediaIdentities(feed.id, keys)) delivered.add(k);
    }
  }
  const fresh = ranked.filter((r) => !delivered.has(r.mediaIdentity));
  const videos = opts.limit === null ? fresh : fresh.slice(0, Math.max(0, opts.limit));

  const withTranscript = videos.filter((v) => v.candidate.transcriptChars !== null);
  const needAsr = opts.noTranscripts ? 0 : videos.length - withTranscript.length;
  // Per video: 1 embed; with transcripts also 1 thread + its chunks (an
  // un-transcribed one is assumed to land as 1 chunk after ASR).
  const videoMessages = opts.noTranscripts
    ? videos.length
    : videos.reduce(
        (n, v) => n + 2 + Math.max(1, Math.ceil((v.candidate.transcriptChars ?? 1) / TRANSCRIPT_CHUNK_CHARS)),
        0,
      );
  const estimatedMessages = formatBatches.length + videoMessages;
  const asrMinutes = needAsr * NOMINAL_ASR_MINUTES_PER_VIDEO;

  const report: { -readonly [K in keyof BackfillReport]: BackfillReport[K] } = {
    refused,
    formats: pendingFormats.length,
    formatMessages: formatBatches.length,
    videos: videos.length,
    videosWithTranscript: withTranscript.length,
    videosNeedingAsr: needAsr,
    estimatedMessages,
    estimatedMinutes: Math.ceil((estimatedMessages * BACKFILL_PACE_MS) / 60_000),
    estimatedAsrMinutes: asrMinutes,
    estimatedAsrUsd: Math.round(((asrMinutes / 60) * GROQ_USD_PER_AUDIO_HOUR) * 100) / 100,
    formatsPosted: 0,
    videosPosted: 0,
    stoppedEarly: null,
  };

  if (!opts.execute || refused.length > 0 || !feed || !botToken) return report;

  // ── Execute: formats ──────────────────────────────────────────────────
  let formatsPosted = 0;
  const failedThisRun = new Set<string>();
  for (let guard = 0; guard < 10_000; guard++) {
    const rows = await deps.formatLedger.list(feed.id);
    const posted = postedFormatIds(rows);
    const remaining = allFormats.filter((f) => !posted.has(f.id) && !failedThisRun.has(f.id));
    if (remaining.length === 0) break;
    const batch = packFormatBatches(remaining, opts.inspirationUrl)[0];
    const formatIds = batch.map((f) => f.id);
    const day = Math.min(0, ...rows.map((r) => r.day)) - 1;
    let claim: { id: string };
    try {
      claim = await deps.formatLedger.create({ feedConfigId: feed.id, day, formatIds });
    } catch (err) {
      if (isUniqueViolation(err)) continue; // a concurrent run took this day — re-read
      throw err;
    }
    const result = await deps.postEmbed(botToken, feed.channelId, backfillEmbed(batch, opts.inspirationUrl));
    if (result.ok) {
      await deps.formatLedger.update(claim.id, { status: "SENT", discordMessageId: result.value.id, sentAt: deps.now() });
      formatsPosted += batch.length;
      await deps.sleep(BACKFILL_PACE_MS);
      continue;
    }
    await deps.formatLedger.update(claim.id, { status: "FAILED", lastErrorKind: result.failure.kind });
    for (const id of formatIds) failedThisRun.add(id);
    deps.log(`[backfill] format batch failed (${result.failure.kind}): ${result.failure.message}`);
    if (result.failure.kind === "rate_limited") {
      await deps.sleep(result.failure.retryAfterMs);
      for (const id of formatIds) failedThisRun.delete(id); // retry after the wait
      continue;
    }
    report.stoppedEarly = `format post failed: ${result.failure.kind}`;
    return { ...report, formatsPosted };
  }

  // ── Execute: videos ───────────────────────────────────────────────────
  let videosPosted = 0;
  const trigger: ClaimInput["trigger"] = opts.noTranscripts ? "BACKFILL_NO_TRANSCRIPT" : "BACKFILL";
  for (const { candidate, mediaIdentity } of videos) {
    const claim = await deps.claimVideo({
      feedConfigId: feed.id,
      mediaIdentity,
      sourceType: candidate.sourceType,
      sourceId: candidate.sourceId,
      postUrl: candidate.postUrl,
      trigger,
    });
    if (!claim.claimed) continue; // a concurrent run or the daily drop has it
    const outcome = await deps.deliver(claim.deliveryId);
    if (outcome.messagesSent > 0) videosPosted++;
    if (outcome.status === "BLOCKED_PERMISSION") {
      report.stoppedEarly = "Discord refused a post (403/404) — fix the bot's channel permission, then re-run";
      break;
    }
    // A 429 is persisted as RETRYABLE + nextAttemptAt (retry_after). Back off
    // that long before the next video; the resume cron finishes this one.
    const now = deps.now().getTime();
    const backoff =
      outcome.status === "RETRYABLE" && outcome.nextAttemptAt ? Math.max(0, outcome.nextAttemptAt.getTime() - now) : 0;
    await deps.sleep(Math.max(backoff, BACKFILL_PACE_MS * Math.max(1, outcome.messagesSent)));
    if (videosPosted > 0 && videosPosted % 50 === 0) deps.log(`[backfill] ${videosPosted}/${videos.length} videos posted`);
  }

  return { ...report, formatsPosted, videosPosted };
}
