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
 * unrecoverable. It is dead-lettered (`unEnrichable`) ONLY when the scrape
 * POSITIVELY proves permanence — a thrown 404 / not-found / private error, or a
 * post that resolves but exposes no video URL. A bare `null` from the scrape is
 * treated as TRANSIENT (see {@link recoverFreshMediaUrl}), because the scrape
 * layer cannot tell a deleted post from a provider 429 / 5xx / timeout.
 *
 * Residual (stopgap, data-integrity R5): a genuinely-deleted post whose scrape
 * ONLY ever returns null (no throw, no not-found envelope surfaced) is
 * re-scraped on every future drain instead of being dead-lettered. This is a
 * bounded, budget-gated re-scrape cost accepted DELIBERATELY over the previous
 * behaviour, which permanently dropped fully-recoverable rows on a transient
 * blip (silent data loss). The residual disappears once the scrape layer
 * surfaces a permanent-vs-transient signal (looter2's `status:false` not-found
 * envelope) to {@link recoverFreshMediaUrl}; that is deferred as more invasive
 * (it must not change the null contract of `fetchInstagramPostViaRapidApi`'s
 * other callers).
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

// Re-export so callers that already depend on the recovery module's public
// surface (RecoverAndRetryDeps.transcribe returns Promise<TranscriptionOutcome>)
// can import the type from here — the transcript backfill + its tests do. Without
// this the type is used but not exported (TS2459) — a pre-existing gap.
export type { TranscriptionOutcome } from "@/lib/inspiration/transcribe";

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
  /** Stored URL fetched fine but the clip has no speech (no re-scrape). (R6) */
  NO_SPEECH_STORED: "no-speech-stored-url",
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
   * Whether the scrape provider key is configured. Default reads
   * `process.env.RAPIDAPI_KEY`. Since R5 a null scrape is TRANSIENT regardless
   * of the key (an ambiguous null never dead-letters), so this now only refines
   * the transient `reason` (no-rapidapi-key vs ambiguous-null-scrape) for ops
   * triage — it no longer gates a dead verdict.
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
 * CONSERVATIVE dead-lettering (data-integrity, R5): a row is classified `dead`
 * (→ the caller flips `unEnrichable`, dropping it from BOTH the worker and the
 * backfill FOREVER) ONLY on a POSITIVELY-detected permanent condition:
 *   - a thrown scrape error classified permanent by {@link isPermanentScrapeError}
 *     (404 / not-found / private), or
 *   - a scrape that positively FOUND the post but exposed no video CDN URL
 *     (`result.mediaUrl === null` → {@link RECOVERY_REASON.NO_MEDIA}, e.g. an
 *     image / carousel post).
 *
 * A bare `null` from the single-post helper is AMBIGUOUS — the scrape layer
 * (`fetchLooter2Post`) collapses a genuine not-found envelope AND every
 * transient failure (429 / 5xx / network / timeout / empty payload / missing
 * key) to the SAME null, never surfacing which — so it is classified
 * `transient` (row left recoverable, retried on a later pass), NEVER `dead`.
 * This trades a bounded re-scrape cost (a genuinely-deleted post that only ever
 * returns null is re-scraped on future drains instead of dead-lettered) for the
 * elimination of silent, permanent data loss on a transient provider hiccup.
 * See the module doc for the residual + the (deferred) way to remove it.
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
    // R5 (data-integrity): an ambiguous null is TRANSIENT, never dead. The
    // scrape helper returns the same null for a deleted post AND for a
    // provider 429 / 5xx / network timeout / empty payload / missing key, so
    // dead-lettering here would permanently drop a fully-recoverable row on a
    // transient blip. Leave it recoverable (transcript null, unEnrichable
    // false) so a later pass retries it. `hasKey()` only refines the reason.
    const reason = hasKey() ? "ambiguous-null-scrape" : "no-rapidapi-key";
    return { status: "transient", reason };
  }

  if (result.mediaUrl) {
    return { status: "refreshed", mediaUrl: result.mediaUrl };
  }
  // Post positively FOUND but exposes no video CDN URL (image / carousel) — a
  // positively-detected permanent condition, so this DOES dead-letter.
  return { status: "dead", reason: RECOVERY_REASON.NO_MEDIA };
}

// ─── Step 2: re-scrape + retry transcription once ───────────────────────────

export type RecoveryDecision =
  | "recovered" // fresh URL + a real transcript
  | "recovered-no-speech" // fresh URL, retry produced no speech → unEnrichable (DEFERRED: caller marks post-settle)
  | "still-unfetchable" // fresh URL obtained, retry STILL a media-fetch failure → AMBIGUOUS, left retryable (NOT marked)
  | "retry-transient" // fresh URL, retry hit a transient ASR error → left for next pass
  | "dead" // post gone / no media → unEnrichable (DEFERRED: caller marks post-settle)
  | "unsupported" // platform not single-post-recoverable → left as-is
  | "scrape-transient" // scrape hit a transient error → left for next pass
  | "stored-no-speech"; // stored URL fetched fine but has no speech → unEnrichable (R6, DEFERRED)

export interface RecoveryResult {
  decision: RecoveryDecision;
  transcript: string | null;
  /** The fresh CDN URL, when a re-scrape produced one. */
  mediaUrl: string | null;
  reason?: string;
  /**
   * True when THIS pass wrote `unEnrichable` mid-flow. Always `false` now: every
   * permanent outcome (dead / no-speech) DEFERS its dead-letter to the caller's
   * post-settle write, and every ambiguous outcome (still-unfetchable / transient)
   * stays retryable. Kept on the interface for backward compat + the caller's
   * defensive tally; a future mid-flow marker would set it true.
   */
  markedUnEnrichable: boolean;
}

export interface RecoverAndRetryDeps extends RecoverMediaUrlDeps {
  /** Injectable transcriber. Default = {@link transcribeFromUrlWithOutcome}. */
  transcribe?: (
    mediaUrl: string | null | undefined,
  ) => Promise<TranscriptionOutcome>;
  /** Persist a fresh mediaUrl to the row. Default = prisma update. */
  persistMediaUrl?: (id: string, mediaUrl: string) => Promise<void>;
  /**
   * `unEnrichable` writer. NO LONGER called mid-flow by
   * {@link recoverAndRetryTranscript} — every permanent dead-letter is now
   * DEFERRED to the CALLER's post-settle write (see backfill-transcripts.ts,
   * which resolves this to its post-settle writer). Retained so the backfill can
   * inject a dry-run no-op / the prisma default. Default = prisma update.
   */
  markUnEnrichable?: (id: string, reason: string) => Promise<void>;
  /** Observer for stats/reporting (the backfill tallies decisions here). */
  onDecision?: (result: RecoveryResult) => void;
  /**
   * Reports Groq's real reported audio length (seconds, or `null` when Groq
   * didn't report it) each time an ASR call yields a usable transcript — the
   * first-attempt success AND the post-re-scrape retry success both fire it,
   * exactly once per usable transcript. The popular-creator worker wires this
   * to its {@link AsrMeter} so the daily ASR budget reconciles a NOMINAL
   * reservation to real minutes. Callers that omit it are unaffected.
   */
  onAsrDuration?: (sec: number | null) => void;
}

const defaultPersistMediaUrl = async (
  id: string,
  mediaUrl: string,
): Promise<void> => {
  await prisma.publicCreatorVideo.update({ where: { id }, data: { mediaUrl } });
};

/**
 * Default `unEnrichable` writer — a single-row prisma update. Exported so the
 * transcript backfill can reuse it as its production fallback when it performs
 * the DEFERRED, post-settle no-speech dead-letter (Finding 1) instead of relying
 * on {@link recoverAwareTranscribe} to write mid-flow.
 */
export const defaultMarkUnEnrichable = async (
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
 * transcription exactly ONCE. Writes NOTHING to `unEnrichable` mid-flow — every
 * terminal dead-letter is DEFERRED to the caller's post-settle write (symmetric
 * to the no-speech deferral), because this returns `transcript:null` and
 * `enrichVideo` then proceeds to the throwable `persistScalars`/`persistEmbedding`;
 * a mid-flow flip would strand the row (`unEnrichable=true, enrichedAt=null`) on a
 * TRANSIENT downstream throw. Terminal-outcome handling:
 *   - `dead` (post positively 404/private/no-media): POSITIVELY-permanent →
 *     emits `markedUnEnrichable:false`; the CALLER dead-letters post-settle.
 *   - `recovered-no-speech` (fresh URL fetched, silent clip): permanent for
 *     re-transcription → emits `markedUnEnrichable:false`; caller dead-letters.
 *   - `still-unfetchable` (fresh URL obtained, Groq STILL can't fetch it):
 *     AMBIGUOUS / possibly-transient → left retryable, NOT dead-lettered at all.
 * Transient scrape / ASR errors and unsupported platforms are left untouched
 * (retryable next pass).
 *
 * Cost bound: ≤ 1 single-post scrape + ≤ 1 ASR retry. Never loops.
 */
export async function recoverAndRetryTranscript(
  row: RecoveryRow,
  deps: RecoverAndRetryDeps = {},
): Promise<RecoveryResult> {
  const transcribe = deps.transcribe ?? transcribeFromUrlWithOutcome;
  const persistMediaUrl = deps.persistMediaUrl ?? defaultPersistMediaUrl;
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
    // POSITIVELY-permanent: a confirmed permanent scrape throw (404 / not-found /
    // private) OR a scrape that found the post but exposed no video CDN URL
    // (image / carousel). The dead-letter is DEFERRED to post-settle — symmetric
    // to the no-speech branches — because writing `unEnrichable=true` MID-FLOW
    // here would strand the row: this returns `transcript:null`, so `enrichVideo`
    // proceeds to the throwable `persistScalars`/`persistEmbedding`, and a
    // TRANSIENT throw there would leave an already-flipped row
    // `unEnrichable=true, enrichedAt=null` — permanently excluded from BOTH loops.
    // Emit `markedUnEnrichable:false` and let the CALLER dead-letter AFTER the row
    // settles:
    //   - the BACKFILL marks `unEnrichable` post-settle (it re-selects on
    //     `transcript IS NULL`, so it needs the mark to stop re-scraping a gone
    //     post every drain);
    //   - the WORKER wires no deps, so nothing is marked here; a clean settle
    //     stamps `enrichedAt` (the stored mediaUrl is still truthy, so
    //     `enrichVideo`'s `!caption && !mediaUrl` early-return never fires),
    //     excluding the row via `enrichedAt IS NULL`, and a transient downstream
    //     throw leaves `unEnrichable=false` → retried.
    logger.log(
      `[transcript-recovery] ${row.id}: dead (${recovery.reason}) — deferring unEnrichable to post-settle`,
    );
    return emit({
      decision: "dead",
      transcript: null,
      mediaUrl: null,
      reason: recovery.reason,
      markedUnEnrichable: false,
    });
  }

  // recovery.status === "refreshed" — persist the fresh URL and retry once.
  const freshUrl = recovery.mediaUrl;
  await persistMediaUrl(row.id, freshUrl);

  const retry = await transcribe(freshUrl);

  if (retry.status === "ok") {
    logger.log(`[transcript-recovery] ${row.id}: recovered transcript after re-scrape`);
    // Real ASR ran on the fresh URL — report its length for budget reconcile.
    deps.onAsrDuration?.(retry.durationSec ?? null);
    return emit({
      decision: "recovered",
      transcript: retry.transcript,
      mediaUrl: freshUrl,
      markedUnEnrichable: false,
    });
  }

  if (retry.status === "empty") {
    // TERMINAL no-speech (R6), DEFERRED marking (Round 3 — symmetric to Finding
    // 1's stored-no-speech deferral): the fresh re-scraped URL fetched fine but
    // the clip is genuinely silent. A silent clip yields no transcript however
    // often it is retried, so it must not be re-transcribed every backfill drain
    // — but it is NOT unrecoverable (the caption-derived hook/format/embedding are
    // still valid). Do NOT write `unEnrichable` mid-flow: a LATER `enrichVideo`
    // step (`persistScalars` / `persistEmbedding`) can throw TRANSIENTLY, and the
    // LIVE worker's retry selector (`enrichedAt IS NULL AND unEnrichable=false`)
    // would then exclude an already-flipped row FOREVER (permanent strand). Emit
    // the decision with `markedUnEnrichable:false` and let the CALLER dead-letter
    // AFTER the row settles — exactly as the stored-no-speech branch does:
    //   - the BACKFILL marks `unEnrichable` post-settle (backfill-transcripts.ts);
    //   - the WORKER wires NO deps here, so nothing is marked; it relies on
    //     `enrichVideo` stamping `enrichedAt` to exclude a cleanly-settled row,
    //     and a transient downstream throw leaves `unEnrichable=false` → retried.
    // The fresh URL was already persisted, so a retry is cheap (no re-scrape).
    // F3: Groq FETCHED + PROCESSED the fresh URL's audio (it just had no
    // speech), so those minutes are real — report the reported length so a
    // metered caller reconciles/keeps the reservation instead of refunding it.
    deps.onAsrDuration?.(retry.durationSec ?? null);
    return emit({
      decision: "recovered-no-speech",
      transcript: null,
      mediaUrl: freshUrl,
      reason: RECOVERY_REASON.NO_SPEECH,
      markedUnEnrichable: false,
    });
  }

  if (retry.status === "media-unfetchable") {
    // AMBIGUOUS / possibly-transient — NOT dead-lettered. We just obtained a FRESH
    // URL from a SUCCESSFUL re-scrape (the post EXISTS and exposes a video), yet
    // Groq still could not FETCH it. `media-unfetchable` is a CONSERVATIVE verdict
    // (isMediaFetchError excludes 429 / 5xx / timeout / socket / quota FIRST), so
    // on a seconds-old URL "expired" is impossible — the residual causes are
    // geo-restriction / private-media / a CDN 403 that slipped the exclusion
    // filter, i.e. a statement about GROQ's fetch, NOT proof the post is gone.
    // Per the invariant (ambiguous conditions stay retryable) and the module's R5
    // conservatism, we do NOT mark `unEnrichable` here, and we do NOT defer a mark
    // — the row is left retryable (`transcript:null, unEnrichable:false`). The
    // fresh URL was persisted, so a later retry is cheap; the WORKER excludes a
    // cleanly-settled row via `enrichedAt`, and the BACKFILL re-scrapes it on a
    // later drain (a bounded, R5-style residual cost accepted over permanently
    // dropping a LIVE post on an ambiguous fetch failure). The distinct decision
    // is kept for observability (summary.stillUnfetchable / freshUrlObtained).
    logger.warn(
      `[transcript-recovery] ${row.id}: fresh URL still unfetchable — left retryable (ambiguous, not dead-lettered)`,
    );
    return emit({
      decision: "still-unfetchable",
      transcript: null,
      mediaUrl: freshUrl,
      reason: RECOVERY_REASON.STILL_UNFETCHABLE,
      markedUnEnrichable: false,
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
 * (rate-limit, quota, timeout, missing key) returns `null` WITHOUT a re-scrape
 * — exactly the "don't re-scrape on other errors" contract.
 *
 * TERMINAL no-speech (R6), DEFERRED marking (Finding 1): if the stored URL
 * fetches fine but the clip has NO speech (`status:"empty"`), a no-speech clip
 * yields no transcript no matter how often it is retried, so it should not be
 * re-transcribed on every backfill drain. But it is NOT unrecoverable — the
 * caption-derived hook/format/embedding are still valid. This function therefore
 * does NOT write `unEnrichable` itself: a mid-flow side-effect write would strand
 * the row if a LATER `enrichVideo` step (e.g. `persistScalars`) threw
 * TRANSIENTLY, because the worker's transient-retry selector
 * (`enrichedAt IS NULL AND unEnrichable=false`) would then exclude an
 * already-flipped row and never retry it. Instead it emits a `stored-no-speech`
 * DECISION (`markedUnEnrichable:false`) and returns `null`; the CALLER
 * dead-letters AFTER the row fully settles:
 *   - the BACKFILL marks `unEnrichable` post-settle (see backfill-transcripts.ts)
 *     — that is where R6's re-selection benefit is actually needed (it filters
 *     `transcript IS NULL`, ignoring `enrichedAt`);
 *   - the WORKER wires NO deps here, so nothing is marked; it relies on
 *     `enrichVideo` stamping `enrichedAt` on a successful settle to exclude the
 *     row via `enrichedAt IS NULL`, and a transient downstream throw leaves
 *     `unEnrichable=false` so the next tick legitimately retries.
 * No re-scrape happens on this branch either — only a stale / unfetchable URL is
 * ever re-scraped.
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
  if (first.status === "ok") {
    // Stored URL transcribed on the first attempt — report Groq's real length
    // for the daily ASR budget reconcile (no-op when no meter is wired).
    deps.onAsrDuration?.(first.durationSec ?? null);
    return first.transcript;
  }

  if (first.status === "empty") {
    // Stored URL fetched fine, clip has no speech — terminal for RE-TRANSCRIPTION
    // but recoverable for caption-derived enrichment. Finding 1: do NOT write
    // unEnrichable here (mid-flow) — that would strand the row on a later
    // transient enrichVideo failure. Signal the caller via the decision; the
    // backfill dead-letters post-settle, the worker relies on enrichedAt. No
    // re-scrape.
    const logger = deps.logger ?? CONSOLE_LOGGER;
    logger.log(
      `[transcript-recovery] ${video.id}: stored URL has no speech — terminal no-speech (caller dead-letters post-settle)`,
    );
    // F3: the stored URL FETCHED + PROCESSED audio (it just had no speech), so
    // those minutes are real — report the reported length so a metered caller
    // reconciles/keeps the reservation instead of refunding it. (No re-scrape.)
    deps.onAsrDuration?.(first.durationSec ?? null);
    deps.onDecision?.({
      decision: "stored-no-speech",
      transcript: null,
      mediaUrl: null,
      reason: RECOVERY_REASON.NO_SPEECH_STORED,
      markedUnEnrichable: false,
    });
    return null;
  }

  if (first.status !== "media-unfetchable") {
    // error / skipped → no re-scrape (only a stale URL is re-scraped).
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
