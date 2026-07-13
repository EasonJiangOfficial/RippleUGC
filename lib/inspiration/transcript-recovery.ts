/**
 * Transcript recovery — re-scrape an expired media URL and retry transcription.
 *
 * The problem
 * ───────────
 * A `PublicCreatorVideo` row's `mediaUrl` is an Instagram signed-CDN URL that
 * expires. Once expired, Groq (which fetches the media itself) returns a
 * media-fetch failure (403 / "failed to retrieve media"), so transcription
 * yields nothing. The row's metadata is intact — only the CDN URL is stale — so
 * the fix is to re-resolve the video's CURRENT `mediaUrl` from the platform and
 * retry ASR exactly once.
 *
 * This module is the shared core behind BOTH:
 *   - the DURABLE fix: `worker/popular-creator-enrich.ts` passes
 *     {@link recoverAwareTranscribe} to `enrichVideo` so a live 403 self-heals.
 *   - the BACKFILL: `lib/inspiration/backfill-transcripts.ts` drains the
 *     ~1.9k retired backlog rows through the same path.
 *
 * Re-scrape reuses the EXISTING single-post scrape path
 * ({@link fetchInstagramPostViaRapidApi}, looter2 `GET /post?url=…`) at the
 * "bulk" budget tier — no new scraper. Cost is bounded to at most ONE re-scrape
 * plus ONE ASR retry per row per pass; the loop never re-tries beyond that.
 *
 * Recovery ceiling (honest): a post that has been DELETED / made private is
 * unrecoverable — the single-post scrape returns nothing and the row is marked
 * `unEnrichable` so it is never re-attempted. Recovery is only possible while
 * the underlying IG post still exists.
 *
 * All I/O seams (scraper, transcriber, DB writers) are injectable so the unit
 * suite runs with zero network / DB traffic.
 */
import { prisma } from "@/lib/prisma";
import {
  fetchInstagramPostViaRapidApi,
} from "@/lib/scrape/instagram-inspiration";
import { Looter2BudgetExhaustedError } from "@/lib/scrape/looter2-budget";
import {
  isPermanentScrapeError as defaultIsPermanentScrapeError,
} from "@/lib/inspiration/backfill-mediaurls";
import {
  transcribeFromUrlWithOutcome,
  type TranscriptionOutcome,
} from "@/lib/inspiration/transcribe";

/** The minimum a row must expose for the single-post re-scrape. */
export interface RecoveryRow {
  id: string;
  /** Platform enum value — only INSTAGRAM is single-post-recoverable today. */
  platform: string | null;
  /** Shortcode-bearing IG post URL (schema: PublicCreatorVideo.postUrl, non-null). */
  postUrl: string | null;
  platformVideoId: string | null;
}

/** Auditable `unEnrichableReason` strings — exported so tests + UI can assert. */
export const RECOVERY_REASON = {
  /** Single-post scrape resolved nothing (deleted / private / provider error). */
  DEAD: "post-deleted-or-unavailable",
  /** Scrape found the post but it exposed no video CDN URL (image/carousel). */
  NO_MEDIA: "scrape-returned-no-media",
  /** Fresh URL obtained, but ASR still could not fetch it (geo/private media). */
  STILL_UNFETCHABLE: "media-unfetchable-after-rescrape",
  /** Fresh URL obtained + transcribed, but the clip has no speech. */
  NO_SPEECH: "no-speech-after-rescrape",
} as const;

interface Logger {
  log: (msg: string) => void;
  warn: (msg: string) => void;
}

const CONSOLE_LOGGER: Logger = {
  log: (m) => console.log(m),
  warn: (m) => console.warn(m),
};

// ─── Step 1: re-resolve the current media URL (single-post scrape) ──────────

export type MediaUrlRecovery =
  | { status: "refreshed"; mediaUrl: string }
  | { status: "dead"; reason: string }
  | { status: "unsupported"; reason: string }
  | { status: "transient"; reason: string };

export interface RecoverMediaUrlDeps {
  /**
   * Injectable single-post scraper. Default wires to
   * {@link fetchInstagramPostViaRapidApi} at the "bulk" budget tier (defers at
   * the 80% daily looter2 ceiling so user-facing scrapes keep headroom). Returns
   * `null` on a soft failure; may THROW {@link Looter2BudgetExhaustedError}.
   */
  scrapeInstagramPost?: (
    postUrl: string,
  ) => Promise<{ mediaUrl: string | null } | null>;
  /** Permanent-vs-transient scrape-error classifier. Default = backfill's. */
  isPermanentScrapeError?: (err: unknown) => boolean;
  /**
   * Whether the scrape provider key is configured — gates the null→dead
   * classification (a missing key must never dead-letter a recoverable row).
   * Default reads `process.env.RAPIDAPI_KEY`.
   */
  hasRapidApiKey?: () => boolean;
  logger?: Logger;
}

const defaultScrapeInstagramPost = async (
  postUrl: string,
): Promise<{ mediaUrl: string | null } | null> => {
  const result = await fetchInstagramPostViaRapidApi(postUrl, { tier: "bulk" });
  return result ? { mediaUrl: result.mediaUrl } : null;
};

/**
 * Re-resolve a video's CURRENT media URL via a single-post scrape and classify
 * the result. Never throws — a scrape throw is caught and classified.
 *
 * `dead` on a `null` result is guarded by {@link RecoverMediaUrlDeps.hasRapidApiKey}
 * so a missing provider key degrades to `transient` instead of dead-lettering.
 * A looter2 429 / network blip ALSO surfaces as `null` from the single-post
 * helper, so a `dead` verdict here is a best-effort "post appears gone" — the
 * canary/throttling + bulk-tier budget gate keep that risk bounded (see module
 * doc + backfill-transcripts.ts).
 */
export async function recoverFreshMediaUrl(
  row: RecoveryRow,
  deps: RecoverMediaUrlDeps = {},
): Promise<MediaUrlRecovery> {
  const logger = deps.logger ?? CONSOLE_LOGGER;
  const isPermanent =
    deps.isPermanentScrapeError ?? defaultIsPermanentScrapeError;
  const hasKey =
    deps.hasRapidApiKey ?? (() => Boolean(process.env.RAPIDAPI_KEY));

  const platform = (row.platform ?? "").toUpperCase();
  if (platform !== "INSTAGRAM") {
    return {
      status: "unsupported",
      reason: `no-single-post-scrape-for-${platform || "unknown"}`,
    };
  }
  if (!row.postUrl) {
    // Can't build a single-post request without the post URL — don't dead-letter.
    return { status: "unsupported", reason: "missing-post-url" };
  }

  const scrape = deps.scrapeInstagramPost ?? defaultScrapeInstagramPost;

  let result: { mediaUrl: string | null } | null;
  try {
    result = await scrape(row.postUrl);
  } catch (err) {
    if (err instanceof Looter2BudgetExhaustedError) {
      return { status: "transient", reason: "scrape-budget-exhausted" };
    }
    const msg = err instanceof Error ? err.message : String(err);
    if (isPermanent(err)) {
      return { status: "dead", reason: RECOVERY_REASON.DEAD };
    }
    logger.warn(`[transcript-recovery] transient scrape error for ${row.id}: ${msg}`);
    return { status: "transient", reason: msg.slice(0, 200) };
  }

  if (!result) {
    if (!hasKey()) {
      return { status: "transient", reason: "no-rapidapi-key" };
    }
    // Post could not be resolved — deleted / private / provider error envelope.
    return { status: "dead", reason: RECOVERY_REASON.DEAD };
  }

  if (result.mediaUrl) {
    return { status: "refreshed", mediaUrl: result.mediaUrl };
  }
  // Post exists but exposes no video CDN URL (image / carousel).
  return { status: "dead", reason: RECOVERY_REASON.NO_MEDIA };
}

// ─── Step 2: re-scrape + retry transcription once ───────────────────────────

export type RecoveryDecision =
  | "recovered" // fresh URL + a real transcript
  | "recovered-no-speech" // fresh URL, retry produced no speech → unEnrichable
  | "still-unfetchable" // fresh URL, retry STILL a media-fetch failure → unEnrichable
  | "retry-transient" // fresh URL, retry hit a transient ASR error → left for next pass
  | "dead" // post gone / no media → unEnrichable
  | "unsupported" // platform not single-post-recoverable → left as-is
  | "scrape-transient"; // scrape hit a transient error → left for next pass

export interface RecoveryResult {
  decision: RecoveryDecision;
  transcript: string | null;
  /** The fresh CDN URL, when a re-scrape produced one. */
  mediaUrl: string | null;
  reason?: string;
  /** True when this pass marked the row `unEnrichable`. */
  markedUnEnrichable: boolean;
}

export interface RecoverAndRetryDeps extends RecoverMediaUrlDeps {
  /** Injectable transcriber. Default = {@link transcribeFromUrlWithOutcome}. */
  transcribe?: (
    mediaUrl: string | null | undefined,
  ) => Promise<TranscriptionOutcome>;
  /** Persist a fresh mediaUrl to the row. Default = prisma update. */
  persistMediaUrl?: (id: string, mediaUrl: string) => Promise<void>;
  /** Flip the row to `unEnrichable`. Default = prisma update. */
  markUnEnrichable?: (id: string, reason: string) => Promise<void>;
  /** Observer for stats/reporting (the backfill tallies decisions here). */
  onDecision?: (result: RecoveryResult) => void;
}

const defaultPersistMediaUrl = async (
  id: string,
  mediaUrl: string,
): Promise<void> => {
  await prisma.publicCreatorVideo.update({ where: { id }, data: { mediaUrl } });
};

const defaultMarkUnEnrichable = async (
  id: string,
  reason: string,
): Promise<void> => {
  await prisma.publicCreatorVideo.update({
    where: { id },
    data: {
      unEnrichable: true,
      unEnrichableReason: reason.slice(0, 200),
      unEnrichableCheckedAt: new Date(),
    },
  });
};

/**
 * Re-scrape the row's fresh media URL and, if obtained, persist it and retry
 * transcription exactly ONCE. Marks the row `unEnrichable` on the terminal
 * outcomes (dead post, retry-still-unfetchable, retry-no-speech) so it is never
 * re-attempted; leaves it untouched (retryable next pass) on a transient scrape
 * / ASR error; leaves it untouched on an unsupported platform.
 *
 * Cost bound: ≤ 1 single-post scrape + ≤ 1 ASR retry. Never loops.
 */
export async function recoverAndRetryTranscript(
  row: RecoveryRow,
  deps: RecoverAndRetryDeps = {},
): Promise<RecoveryResult> {
  const transcribe = deps.transcribe ?? transcribeFromUrlWithOutcome;
  const persistMediaUrl = deps.persistMediaUrl ?? defaultPersistMediaUrl;
  const markUnEnrichable = deps.markUnEnrichable ?? defaultMarkUnEnrichable;
  const logger = deps.logger ?? CONSOLE_LOGGER;

  const emit = (result: RecoveryResult): RecoveryResult => {
    deps.onDecision?.(result);
    return result;
  };

  const recovery = await recoverFreshMediaUrl(row, deps);

  if (recovery.status === "unsupported") {
    logger.warn(
      `[transcript-recovery] ${row.id}: unsupported (${recovery.reason}) — left as-is`,
    );
    return emit({
      decision: "unsupported",
      transcript: null,
      mediaUrl: null,
      reason: recovery.reason,
      markedUnEnrichable: false,
    });
  }

  if (recovery.status === "transient") {
    logger.warn(
      `[transcript-recovery] ${row.id}: transient scrape (${recovery.reason}) — retry next pass`,
    );
    return emit({
      decision: "scrape-transient",
      transcript: null,
      mediaUrl: null,
      reason: recovery.reason,
      markedUnEnrichable: false,
    });
  }

  if (recovery.status === "dead") {
    await markUnEnrichable(row.id, recovery.reason);
    logger.log(
      `[transcript-recovery] ${row.id}: dead (${recovery.reason}) — marked unEnrichable`,
    );
    return emit({
      decision: "dead",
      transcript: null,
      mediaUrl: null,
      reason: recovery.reason,
      markedUnEnrichable: true,
    });
  }

  // recovery.status === "refreshed" — persist the fresh URL and retry once.
  const freshUrl = recovery.mediaUrl;
  await persistMediaUrl(row.id, freshUrl);

  const retry = await transcribe(freshUrl);

  if (retry.status === "ok") {
    logger.log(`[transcript-recovery] ${row.id}: recovered transcript after re-scrape`);
    return emit({
      decision: "recovered",
      transcript: retry.transcript,
      mediaUrl: freshUrl,
      markedUnEnrichable: false,
    });
  }

  if (retry.status === "empty") {
    await markUnEnrichable(row.id, RECOVERY_REASON.NO_SPEECH);
    return emit({
      decision: "recovered-no-speech",
      transcript: null,
      mediaUrl: freshUrl,
      reason: RECOVERY_REASON.NO_SPEECH,
      markedUnEnrichable: true,
    });
  }

  if (retry.status === "media-unfetchable") {
    await markUnEnrichable(row.id, RECOVERY_REASON.STILL_UNFETCHABLE);
    logger.warn(
      `[transcript-recovery] ${row.id}: fresh URL still unfetchable — marked unEnrichable`,
    );
    return emit({
      decision: "still-unfetchable",
      transcript: null,
      mediaUrl: freshUrl,
      reason: RECOVERY_REASON.STILL_UNFETCHABLE,
      markedUnEnrichable: true,
    });
  }

  // retry.status === "error" | "skipped" — a transient ASR error or a missing
  // key. The fresh URL is already persisted, so the NEXT pass retries cheaply
  // without re-scraping. Do NOT dead-letter.
  const reason = retry.status === "error" ? retry.message : "asr-skipped";
  logger.warn(
    `[transcript-recovery] ${row.id}: retry transient (${reason}) — left for next pass`,
  );
  return emit({
    decision: "retry-transient",
    transcript: null,
    mediaUrl: freshUrl,
    reason: reason.slice(0, 200),
    markedUnEnrichable: false,
  });
}

// ─── enrichVideo integration: recovery-aware transcription override ─────────

/** The subset of an enrichable video the recovery override needs. */
export interface RecoverAwareVideo {
  id: string;
  mediaUrl: string | null;
  platform?: string | null;
  postUrl?: string | null;
  platformVideoId?: string | null;
}

/**
 * Drop-in replacement for the transcription step inside `enrichVideo`: try the
 * stored URL first, and ONLY on a media-fetch failure (expired/blocked CDN URL)
 * re-scrape the current URL and retry ASR once. A non-media-fetch failure
 * (rate-limit, quota, timeout, no-speech, missing key) returns `null` WITHOUT a
 * re-scrape — exactly the "don't re-scrape on other errors" contract.
 *
 * Wire it into `enrichVideo` via `options.transcribe`; callers that don't wire
 * it keep the plain `transcribeFromUrl` behaviour unchanged.
 */
export async function recoverAwareTranscribe(
  video: RecoverAwareVideo,
  deps: RecoverAndRetryDeps = {},
): Promise<string | null> {
  const transcribe = deps.transcribe ?? transcribeFromUrlWithOutcome;

  const first = await transcribe(video.mediaUrl);
  if (first.status === "ok") return first.transcript;
  if (first.status !== "media-unfetchable") {
    // empty / error / skipped → no re-scrape (only a stale URL is re-scraped).
    return null;
  }

  const result = await recoverAndRetryTranscript(
    {
      id: video.id,
      platform: video.platform ?? null,
      postUrl: video.postUrl ?? null,
      platformVideoId: video.platformVideoId ?? null,
    },
    deps,
  );
  return result.transcript;
}
