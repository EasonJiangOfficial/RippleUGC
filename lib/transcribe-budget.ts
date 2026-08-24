/**
 * ASR daily-budget GATE for on-demand reference-video transcription
 * (POST /api/transcribe + lib/transcription.ts's transcribeFromMedia).
 *
 * Does NOT invent a new counter — lib/inspiration/asr-budget.ts already owns
 * the shared daily ASR minutes counter (Redis, `inspiration:asr:minutes:
 * <UTC-date>`, `ASR_DAILY_MINUTES_LIMIT` default 500 min, fail-open) and
 * app/api/posts/[id]/transcribe/route.ts already consumes it correctly. A
 * SECOND independent ceiling would let total spend exceed either one, so this
 * module is a thin GATE WRAPPER around `reserveDailyAsrBudget`, adding only:
 *
 *   1. A distinct, typed error ({@link AsrBudgetExhaustedError}) so a budget
 *      denial can never be confused with a genuine transcription failure.
 *   2. A once-per-UTC-day admin alert on the first blocked request.
 *   3. Non-poisoning semantics (see below).
 *
 * THE CRITICAL LESSON (do not repeat this bug)
 * ─────────────────────────────────────────────
 * `Looter2BudgetExhaustedError` (lib/scrape/looter2-budget.ts) gets swallowed
 * by a caller and converted into a NEGATIVE CACHE ENTRY, so a budget denial
 * is recorded identically to "this post is permanently gone", suppressing
 * retries for hours on perfectly recoverable content. Budget exhaustion must
 * be distinguishable and must poison NOTHING at every layer that touches it:
 *   - it must NOT write to TranscriptCache;
 *   - it must NOT set unEnrichable / unEnrichableReason / asrDeferredUntil on
 *     any row;
 *   - it must NOT call persistTranscript;
 *   - it must NOT mark a BullMQ job permanently failed via any special-cased
 *     path, and must NOT be reported through the 502 "transcription failed"
 *     branch;
 *   - any `catch` that could swallow it MUST re-check
 *     {@link isAsrBudgetExhausted} FIRST and rethrow/branch accordingly.
 *
 * This module never reserves 0 seconds — a 0 reservation can never trip the
 * cap, which was the original bug in this repo's callers (see
 * lib/inspiration/asr-budget.ts's NOMINAL_ASR_SEC doc).
 */
import {
  reserveDailyAsrBudget,
  NOMINAL_ASR_SEC,
  nextAsrBudgetResetAt,
  resolvedDailyLimitMinutes,
  currentAsrMinutesSpent,
} from "@/lib/inspiration/asr-budget";
import { recordAlert, resolveAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { getPublisher } from "@/lib/redis-pubsub";

/**
 * Thrown by {@link reserveTranscriptionBudget} when today's ASR budget is
 * already spent. Deliberately NOT a subclass callers need `instanceof` to
 * recognize across module-registry boundaries — {@link isAsrBudgetExhausted}
 * checks the `kind` discriminant instead, so it works everywhere.
 */
/**
 * Stable machine token embedded in {@link AsrBudgetExhaustedError}'s message.
 *
 * Why a string marker when we already have the `kind` discriminant: BullMQ
 * persists only `failedReason` — the error's MESSAGE TEXT — not the Error
 * object. So when the worker path (lib/transcription.ts) is denied budget,
 * the typed error is gone by the time POST /api/transcribe inspects the dead
 * job; all that survives is a string. Without this marker the route could
 * only distinguish a budget denial from a genuine transcription failure by
 * matching PROSE, which silently breaks the moment someone rewords the
 * message. This token is the contract — never change it without updating
 * {@link isAsrBudgetExhaustedReason} and its tests.
 */
export const ASR_BUDGET_EXHAUSTED_MARKER = "[asr-budget-exhausted]";

export class AsrBudgetExhaustedError extends Error {
  readonly name = "AsrBudgetExhaustedError";
  /** Discriminant — lets any layer tell budget-denial from genuine failure
   *  without string-matching a message. */
  readonly kind = "asr-budget-exhausted" as const;
  /** The next UTC-day boundary, when the shared counter resets. */
  readonly retryAt: Date;

  constructor(retryAt: Date) {
    super(
      `${ASR_BUDGET_EXHAUSTED_MARKER} Transcription is temporarily at capacity — ` +
        `the daily ASR budget is exhausted. Retry after ${retryAt.toISOString()}.`,
    );
    this.retryAt = retryAt;
  }
}

/** Type guard for {@link AsrBudgetExhaustedError} via its `kind` discriminant. */
export function isAsrBudgetExhausted(
  e: unknown,
): e is AsrBudgetExhaustedError {
  return (
    typeof e === "object" &&
    e !== null &&
    (e as { kind?: unknown }).kind === "asr-budget-exhausted"
  );
}

/**
 * Recognize a budget denial that reaches us as a bare STRING rather than a
 * typed error — specifically BullMQ's persisted `failedReason`.
 *
 * This is the last layer of the "exhaustion must never look like a genuine
 * failure" contract. The worker throws {@link AsrBudgetExhaustedError}; BullMQ
 * retries (transcribeQueue is `attempts: 2`) and, since the budget is still
 * spent seconds later, lands the job in `failed` with only the message text
 * retained. POST /api/transcribe's dead-job branch would otherwise report
 * that as a 502 "transcription failed — stop polling", which is EXACTLY the
 * looter2 bug this module exists to avoid: a recoverable, retry-tomorrow
 * budget denial recorded identically to permanent, terminal failure.
 */
export function isAsrBudgetExhaustedReason(
  reason: string | null | undefined,
): boolean {
  return typeof reason === "string" && reason.includes(ASR_BUDGET_EXHAUSTED_MARKER);
}

/** The handle callers use to refund (failure) or reconcile (success). */
export interface TranscriptionBudgetReservation {
  /** Refund this reservation — call on a downstream ASR failure. */
  release: () => Promise<void>;
  /** Rewrite the reservation to the ACTUAL transcribed duration. */
  reconcile: (actualSec: number) => Promise<void>;
}

/**
 * Resolve the seconds to reserve: the caller's known duration when it's a
 * positive number, else {@link NOMINAL_ASR_SEC} — NEVER 0. A 0-second
 * reservation can never push the day's total over the cap, which is exactly
 * the bug this guards against.
 */
function resolveReserveSec(durationSec?: number): number {
  return typeof durationSec === "number" && durationSec > 0
    ? durationSec
    : NOMINAL_ASR_SEC;
}

/**
 * Reserve ASR budget for one transcription attempt. Resolves with a
 * {@link TranscriptionBudgetReservation} handle when allowed; throws
 * {@link AsrBudgetExhaustedError} when today's shared daily cap is already
 * spent (after firing the once-per-day alert, fire-and-forget).
 *
 * Callers MUST call this BEFORE any ASR work — inline Groq call or worker
 * enqueue/transcription — never after.
 */
export async function reserveTranscriptionBudget(
  durationSec?: number,
): Promise<TranscriptionBudgetReservation> {
  const reserveSec = resolveReserveSec(durationSec);
  const reservation = await reserveDailyAsrBudget(reserveSec);

  if (!reservation.allowed) {
    const retryAt = nextAsrBudgetResetAt();
    // Fire-and-forget — alerting must never delay or break the gate. The
    // helper handles its own errors; the extra .catch is a defensive net.
    void alertAsrBudgetExhausted(retryAt).catch(() => {});
    throw new AsrBudgetExhaustedError(retryAt);
  }

  // The paired CLOSE. An ALLOWED reservation is a direct re-evaluation of the
  // exact condition the alert names: today's cap is not spent. The budget
  // resets every UTC day, so without this the CRITICAL row outlives the
  // exhaustion by however long it takes a human to notice — the row from
  // 2026-07-28 was still open weeks later. Closing a CRITICAL is legitimate
  // here (unlike lib/alerts/recovery.ts's inferred success signal) because the
  // condition itself was measured, the same justification
  // `checkHeartbeatStaleness` uses. Fire-and-forget: alert hygiene must never
  // delay or break the gate.
  void resolveAlert({
    source: ALERT_SOURCES.API_TRANSCRIBE,
    code: ALERT_CODES.ASR_BUDGET_EXHAUSTED,
  }).catch(() => {});

  return {
    release: reservation.release,
    reconcile: reservation.reconcile,
  };
}

/** Alert dedupe keys outlive the UTC day they guard (mirrors day counters). */
const ALERT_DEDUPE_TTL_SECONDS = 48 * 60 * 60;

/**
 * Send the once-per-UTC-day CRITICAL admin alert for an exhausted ASR
 * budget. Deduped via Redis `SET key "1" EX 48h NX` (mirrors
 * lib/scrape/looter2-budget.ts's `alertBudgetExhausted`), so only the FIRST
 * blocked request of the day alerts. Wrapped end-to-end in try/catch — a
 * failure here (Redis down, recordAlert down) must never propagate; the gate
 * above has already decided allowed/blocked independently of this.
 */
async function alertAsrBudgetExhausted(retryAt: Date): Promise<void> {
  try {
    const day = new Date().toISOString().slice(0, 10);
    const redis = getPublisher();
    const claimed = await redis.set(
      `transcribe:asr-budget-alert:${day}`,
      "1",
      "EX",
      ALERT_DEDUPE_TTL_SECONDS,
      "NX",
    );
    if (claimed !== "OK") return; // someone already alerted today

    const limitMinutes = resolvedDailyLimitMinutes();
    const spentMinutes = await currentAsrMinutesSpent();

    await recordAlert({
      severity: "CRITICAL",
      source: ALERT_SOURCES.API_TRANSCRIBE,
      code: ALERT_CODES.ASR_BUDGET_EXHAUSTED,
      message:
        `Daily ASR transcription budget exhausted` +
        (spentMinutes !== null
          ? ` (${spentMinutes.toFixed(1)}/${limitMinutes} minutes)`
          : ` (limit ${limitMinutes} minutes)`) +
        `. New on-demand transcription requests return 429 until ${retryAt.toISOString()}.`,
      context: {
        spentMinutes,
        limitMinutes,
        retryAt: retryAt.toISOString(),
      },
    });
  } catch (err) {
    console.warn(
      "[transcribe-budget] failed to send ASR budget exhausted alert:",
      err instanceof Error ? err.message : String(err),
    );
  }
}
