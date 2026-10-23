/**
 * lib/discord/trending/deliver.ts — the Discord trending-drops DELIVERY STATE
 * MACHINE (U5 of tmp/PLAN-discord-trending-drops.md).
 *
 * ═══ THIS FILE IS TWO THINGS, CLEARLY SEPARATED ════════════════════════════
 *
 * 1. THE PURE CORE (everything above "─── DB glue" below): plain functions
 *    over plain data. No Discord HTTP calls, no network, NO PRISMA IMPORT —
 *    every transition function takes a `DeliveryState` (a plain object, not a
 *    Prisma row) and an outcome, and returns a plain patch object. This is
 *    what makes the whole transition table exhaustively unit-testable with
 *    zero mocking (see __tests__/deliver.test.ts) — there is nothing to mock.
 *
 *    Because this half never imports `@/lib/prisma` or touches any table
 *    other than the one row it's reasoning about, it is STRUCTURALLY
 *    incapable of writing to `TranscriptCache`, `unEnrichable`, or
 *    `asrDeferredUntil` — the looter2-class poisoning bug
 *    lib/transcribe-budget.ts's docstring warns about. That invariant isn't
 *    a rule someone has to remember; the module simply has no handle to
 *    those tables.
 *
 * 2. THE DB GLUE (claimTrendDelivery + mintNonce below the pure core): the
 *    one place this file DOES touch Prisma — the claim-then-commit insert
 *    (plan §4.3 step 1). It is deliberately thin: build the row with the
 *    pure `buildClaimData`, then a single `create()` whose only special case
 *    is translating a unique-constraint violation into "someone already
 *    claimed this", exactly like lib/platform-org.ts's `isUniqueViolation`.
 *    No Discord/HTTP call lives here either — sending the embed/thread/chunk
 *    is the caller's job (a future worker unit), which reports back through
 *    the pure `applyXResult` functions above.
 *
 * ═══ WHY `status` NEVER DRIVES A DECISION ALONE ════════════════════════════
 * The four outcome states (RETRYABLE, BLOCKED_PERMISSION, FAILED_TERMINAL,
 * UNKNOWN_SEND_RESULT) don't by themselves say WHICH PHASE stopped — a resume
 * that read only `status` would be ambiguous about whether to re-send the
 * embed, re-create the thread, or resume mid-chunk. `nextAction()` below is
 * the ONE function that decides "what happens next", and it always branches
 * on the progress columns (`discordMessageId`, `threadId`, `chunksSent`,
 * `chunkCount`) and `failedPhase`, never on `status` alone (plan §4.2).
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { randomBytes } from "crypto";
import { nextAsrBudgetResetAt } from "@/lib/inspiration/asr-budget";

// ─────────────────────────────────────────────────────────────────────────
// ─── Types ──────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────

/** Mirrors the Prisma `DiscordTrendDeliveryStatus` enum as a string union so
 *  the pure core never needs to import the generated Prisma enum type. */
export type DeliveryStatus =
  | "CLAIMED"
  | "EMBED_SENT"
  | "AWAITING_TRANSCRIPT"
  | "THREAD_CREATED"
  | "COMPLETE"
  | "RETRYABLE"
  | "BLOCKED_PERMISSION"
  | "FAILED_TERMINAL"
  | "UNKNOWN_SEND_RESULT";

/**
 * Which network phase is in flight. `failedPhase` on the row is exactly this
 * type (plus null) — see the schema doc comment on `DiscordTrendDelivery`.
 * CHUNKS is a fourth value beyond the plan's three-value description of
 * `failedPhase` (EMBED | THREAD | TRANSCRIPT, plan §4.2): the column is a
 * plain `String?`, not a database enum, so adding a more specific label for
 * "a chunk send failed" costs nothing and is more useful to an operator than
 * overloading THREAD for it. Resume correctness never depends on this value
 * for CHUNKS — that's `chunksSent`'s job — this is display-only, same as the
 * other three.
 */
export type DeliveryPhase = "EMBED" | "THREAD" | "TRANSCRIPT" | "CHUNKS";

/**
 * The minimal shape the state machine reasons over — a subset of the
 * `DiscordTrendDelivery` columns (prisma/schema.prisma). Deliberately a
 * plain interface, not the generated Prisma model type: that's what lets
 * every function below run against a literal object in a test with no
 * Prisma client, no mock, no database.
 */
export interface DeliveryState {
  status: DeliveryStatus;
  failedPhase: DeliveryPhase | null;
  discordMessageId: string | null;
  threadId: string | null;
  chunkCount: number | null;
  chunksSent: number;
  attempts: number;
  nextAttemptAt: Date | null;
  lastErrorKind: string | null;
  lastErrorCode: number | null;
  lastErrorAt: Date | null;
  claimedAt: Date;
  completedAt: Date | null;
}

/** A partial update to a `DeliveryState` — what every transition function
 *  returns, and what the (future) caller `update()`s the real row with. */
export type DeliveryPatch = Partial<DeliveryState>;

/** The org-level circuit breaker patch a 401 also produces (plan §7's
 *  "org-scoped circuit breaker" — on `DiscordTrendingFeedConfig`, not on the
 *  delivery row). Plain fields, not a Prisma type, for the same testability
 *  reason as `DeliveryState`. */
export interface ConfigBlockPatch {
  blockedAt: Date;
  blockedReason: string;
}

/**
 * What a caller reports back after attempting a network phase (embed send,
 * thread create, or chunk send). Deliberately its OWN type rather than an
 * import of `lib/discord/rest.ts`'s `DiscordFailure` — this file must have
 * zero coupling to that module's shape (rest.ts is being modified on a
 * concurrent branch, and this state machine must not need updating in lockstep
 * with it), AND `rest.ts`'s `classifyDiscordError` collapses every non-4xx/429
 * failure (including an ambiguous timeout) into one `"unavailable"` kind,
 * which is NOT enough information for this machine: a definite 5xx is safe to
 * retry the SAME way 429 is, but a timeout where the request may have already
 * reached Discord is not (blindly retrying risks a duplicate post) — that
 * is exactly the distinction UNKNOWN_SEND_RESULT exists for (plan §4.2, §4.6).
 * The caller (a future worker unit) is responsible for telling those two
 * apart — e.g. an `AbortError`/socket timeout is `"ambiguous"`; a definite
 * HTTP 5xx response is `"server_error"`.
 */
export type PhaseFailure =
  | { readonly kind: "rate_limited"; readonly retryAfterMs: number }
  | { readonly kind: "forbidden"; readonly code?: number }
  | { readonly kind: "not_found"; readonly code?: number }
  | { readonly kind: "unauthorized"; readonly code?: number }
  | { readonly kind: "server_error"; readonly code?: number }
  | { readonly kind: "ambiguous" };

// ─────────────────────────────────────────────────────────────────────────
// ─── Tunable constants ──────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────

/**
 * Attempt ceiling per phase before a RETRYABLE/ambiguous-eligible failure
 * gives up and becomes FAILED_TERMINAL (plan §4.2: "Attempt ceiling hit").
 * The plan names the outcome but not a number — this is a chosen default,
 * not a value read from the plan. `attempts` resets to 0 whenever a phase
 * SUCCEEDS (see the `applyXSuccess` functions), so this bounds retries
 * WITHIN one phase, not across the whole delivery's lifetime.
 *
 * ponytail: a fixed ceiling, not exponential backoff shaping the cap. Revisit
 * if a real deploy shows 10 attempts (each already spaced by a real Discord
 * retry-after, or SERVER_ERROR_RETRY_DELAY_MS) isn't enough headroom.
 */
export const MAX_PHASE_ATTEMPTS = 10;

/**
 * Backoff for a definite 5xx/network failure that carries no `Retry-After`
 * (unlike 429, which always has one). Plan §4.2 buckets 429/5xx/network
 * together under RETRYABLE; this is the fixed delay used when there's no
 * server-provided figure to honour instead.
 */
export const SERVER_ERROR_RETRY_DELAY_MS = 60_000;

/** Upper bound on jitter added to every RETRYABLE `nextAttemptAt`, so many
 *  configs retrying at once don't all land on the same worker tick (plan
 *  §6.2: "jitter(0..30s)"). */
export const MAX_RETRY_JITTER_MS = 30_000;

// An ambiguous ("timeout mid-flight") outcome gets exactly ONE automatic
// retry before the delivery is left for reconciliation instead (plan §4.2:
// "Retried ONCE with the same enforced nonce; then reconciled") — expressed
// structurally below (via `status === "UNKNOWN_SEND_RESULT"` on entry, not a
// counter) rather than as a tunable constant, since the plan fixes this at
// exactly one and a counter would imply a knob that isn't actually wired.

/**
 * How long to wait before re-probing for a transcript after a first miss
 * (plan §4.5 step 2: "post the embed anyway ... set nextAttemptAt = now + 10 min").
 */
export const TRANSCRIPT_RETRY_DELAY_MS = 10 * 60_000;

/**
 * The ASR wait deadline, measured from `claimedAt` (plan §4.5 step 4:
 * "After ASR_WAIT_DEADLINE_MS (24 h) from claimedAt"). Matches the plan's
 * own constant name.
 */
export const ASR_WAIT_DEADLINE_MS = 24 * 60 * 60_000;

/**
 * Discord's documented `nonce` ceiling on Create Message: "Can be used to
 * verify a message was sent (up to 25 characters)" — confirmed against
 * discord/discord-api-docs (developers/resources/message.mdx) at build time,
 * resolving plan §15 item 2's "from memory, not from a doc read" flag.
 */
export const DISCORD_NONCE_MAX_LENGTH = 25;

/** Length of the base delivery nonce minted at claim time (plan §4.4:
 *  "Stable 16-char base36 value"). Chunk nonces append a base36 chunk index,
 *  which NONCE_LENGTH is chosen to leave headroom for — see the
 *  `buildChunkNonce` doc comment and its exhaustive-length test. */
export const NONCE_LENGTH = 16;

// ─────────────────────────────────────────────────────────────────────────
// ─── Validity guards ────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────

/** Which (status, failedPhase) combinations are a legal starting point for
 *  ATTEMPTING the given phase — i.e. "what each state permits" (the brief's
 *  own phrase). Throwing on an invalid precondition, rather than silently
 *  producing a patch, is what makes a caller's ordering bug visible in a
 *  test instead of corrupting a row in production. */
function assertValidAttempt(state: DeliveryState, phase: DeliveryPhase): void {
  const retrying =
    (state.status === "RETRYABLE" || state.status === "UNKNOWN_SEND_RESULT") &&
    state.failedPhase === phase;
  if (retrying) return;

  const freshStart: Record<DeliveryPhase, DeliveryStatus[]> = {
    EMBED: ["CLAIMED"],
    // A thread attempt starts right after the embed (transcript already
    // cached) or once a transcript arrives while awaiting one — both leave
    // status EMBED_SENT/AWAITING_TRANSCRIPT with chunkCount now set; see
    // `applyTranscriptFound`.
    THREAD: ["EMBED_SENT", "AWAITING_TRANSCRIPT"],
    TRANSCRIPT: ["EMBED_SENT", "AWAITING_TRANSCRIPT"],
    CHUNKS: ["THREAD_CREATED"],
  };
  if (freshStart[phase].includes(state.status)) {
    if (phase === "THREAD" && state.chunkCount === null) {
      throw new Error(
        `deliver: cannot attempt THREAD before a transcript is resolved (chunkCount is null) — status=${state.status}`,
      );
    }
    return;
  }

  throw new Error(
    `deliver: cannot attempt ${phase} from status=${state.status} failedPhase=${state.failedPhase ?? "null"}`,
  );
}

// ─────────────────────────────────────────────────────────────────────────
// ─── Generic failure → state mapping (plan §4.2, §4.6) ─────────────────
// ─────────────────────────────────────────────────────────────────────────

export interface FailureResult {
  delivery: DeliveryPatch;
  /** Present only for `unauthorized` — the org-level circuit breaker patch
   *  (plan §7's "org-scoped circuit breaker"). The caller applies this to
   *  the config row separately; this module never touches that table. */
  configBlock?: ConfigBlockPatch;
}

/**
 * The ONE place every phase failure (embed, thread, or a chunk send) is
 * mapped onto a status. Every "ugly path" in the plan's failure table (§4.2)
 * is one branch here:
 *
 *   429            → RETRYABLE, nextAttemptAt = now + retryAfterMs + jitter
 *   5xx / network   → RETRYABLE, nextAttemptAt = now + SERVER_ERROR_RETRY_DELAY_MS + jitter
 *   403 / 404       → BLOCKED_PERMISSION, no nextAttemptAt (no auto-retry, ever —
 *                      plan §4.2: "cleared by the admin Retry now action")
 *   401             → BLOCKED_PERMISSION on the delivery (folded into the same
 *                      "Retry now re-enqueues BLOCKED_PERMISSION rows" flow,
 *                      plan §9.1) PLUS the org-level configBlock
 *   ambiguous       → UNKNOWN_SEND_RESULT; retried once (nextAttemptAt = now,
 *                      inside Discord's enforce_nonce dedup window — "checked
 *                      for uniqueness in the past few minutes" per Discord's
 *                      docs, so the retry must happen SOON, never after a long
 *                      wait), then left for reconciliation (nextAttemptAt = null)
 *
 * Either RETRYABLE branch escalates to FAILED_TERMINAL once `attempts` (after
 * this failure) hits MAX_PHASE_ATTEMPTS — "attempt ceiling hit" (plan §4.2).
 */
export function applyFailureResult(
  state: DeliveryState,
  phase: DeliveryPhase,
  failure: PhaseFailure,
  now: Date,
  deps: { jitterMs?: () => number } = {},
): FailureResult {
  assertValidAttempt(state, phase);
  const jitterMs = deps.jitterMs ?? (() => Math.floor(Math.random() * MAX_RETRY_JITTER_MS));
  const attempts = state.attempts + 1;
  const base = { attempts, failedPhase: phase, lastErrorAt: now };

  switch (failure.kind) {
    case "rate_limited": {
      const lastErrorKind = "rate_limited";
      const lastErrorCode = 429;
      if (attempts >= MAX_PHASE_ATTEMPTS) {
        return {
          delivery: {
            ...base,
            status: "FAILED_TERMINAL",
            nextAttemptAt: null,
            completedAt: now,
            lastErrorKind,
            lastErrorCode,
          },
        };
      }
      return {
        delivery: {
          ...base,
          status: "RETRYABLE",
          nextAttemptAt: new Date(now.getTime() + failure.retryAfterMs + jitterMs()),
          lastErrorKind,
          lastErrorCode,
        },
      };
    }

    case "server_error": {
      const lastErrorKind = "server_error";
      const lastErrorCode = failure.code ?? null;
      if (attempts >= MAX_PHASE_ATTEMPTS) {
        return {
          delivery: {
            ...base,
            status: "FAILED_TERMINAL",
            nextAttemptAt: null,
            completedAt: now,
            lastErrorKind,
            lastErrorCode,
          },
        };
      }
      return {
        delivery: {
          ...base,
          status: "RETRYABLE",
          nextAttemptAt: new Date(now.getTime() + SERVER_ERROR_RETRY_DELAY_MS + jitterMs()),
          lastErrorKind,
          lastErrorCode,
        },
      };
    }

    case "forbidden":
      return {
        delivery: {
          ...base,
          status: "BLOCKED_PERMISSION",
          nextAttemptAt: null,
          lastErrorKind: "forbidden",
          lastErrorCode: failure.code ?? 403,
        },
      };

    case "not_found":
      return {
        delivery: {
          ...base,
          status: "BLOCKED_PERMISSION",
          nextAttemptAt: null,
          lastErrorKind: "not_found",
          lastErrorCode: failure.code ?? 404,
        },
      };

    case "unauthorized":
      return {
        delivery: {
          ...base,
          status: "BLOCKED_PERMISSION",
          nextAttemptAt: null,
          lastErrorKind: "unauthorized",
          lastErrorCode: failure.code ?? 401,
        },
        configBlock: {
          blockedAt: now,
          blockedReason: "Discord rejected the bot token (401) during a trending-drop delivery.",
        },
      };

    case "ambiguous": {
      // Whether the one automatic retry has already been used is read from
      // `status`, NOT from the shared
      // `attempts` counter — `attempts` also counts rate_limited/server_error
      // failures of this same phase, and a rate-limit failure right before
      // the first ambiguous one must NOT be mistaken for "already retried".
      // `status === "UNKNOWN_SEND_RESULT"` on entry means a PRIOR ambiguous
      // outcome already put us here and the one grant was already spent on
      // that retry attempt — this is (at least) the second consecutive
      // ambiguous outcome for this phase.
      const alreadyRetried = state.status === "UNKNOWN_SEND_RESULT";
      return {
        delivery: {
          ...base,
          status: "UNKNOWN_SEND_RESULT",
          // Retry ASAP (not later) — Discord's enforce_nonce dedup only
          // holds "in the past few minutes", so a delayed automatic retry
          // could double-post instead of deduping if the original request
          // actually landed.
          nextAttemptAt: alreadyRetried ? null : now,
          lastErrorKind: "ambiguous",
          lastErrorCode: null,
        },
      };
    }
  }
}

/** `blockedReason` for {@link channelBlockFor}. Community feeds only, whose
 *  "Inspo channel" card re-saves the channel (Retry), so it says what to do. */
export const CHANNEL_REFUSED_BLOCK_REASON =
  "Discord refused a post into this channel (a missing permission, or the channel is gone). Fix it in Discord, then save the channel again.";

/**
 * The COMMUNITY-feed channel stop (the "Inspo channel",
 * handoffs/2026-10-22-community-discord-inspo-channel.md D3). `applyFailureResult`
 * makes a 403/404 BLOCKED_PERMISSION on ONE delivery; nothing stopped the
 * channel, so every later drop was attempted, refused and alerted again. This
 * decides whether the refusal names the CHANNEL, so the caller can block the
 * whole feed until its leader re-saves it:
 *
 *   - any 403 (the bot lost View/Send/Embed/thread permissions, or was removed);
 *   - a 404 on the EMBED (the channel itself is gone).
 *
 * A 404 on a THREAD or a CHUNK is one message or one thread gone (a moderator
 * deleted it): that stays a per-delivery block, and the channel keeps posting.
 *
 * Pure, like the rest of this core. The caller applies it to the config row,
 * and only for COMMUNITY feeds: Ripple's own feed and BRAND org feeds keep the
 * per-delivery block and their "Retry now" (which never re-saves the channel).
 */
export function channelBlockFor(
  patch: DeliveryPatch,
  now: Date,
): (ConfigBlockPatch & { blockedCode: number }) | null {
  if (patch.status !== "BLOCKED_PERMISSION") return null;
  const channelWide =
    patch.lastErrorKind === "forbidden" ||
    (patch.lastErrorKind === "not_found" && patch.failedPhase === "EMBED");
  if (!channelWide) return null;
  return {
    blockedAt: now,
    blockedReason: CHANNEL_REFUSED_BLOCK_REASON,
    blockedCode: patch.lastErrorCode ?? (patch.lastErrorKind === "forbidden" ? 403 : 404),
  };
}

// ─────────────────────────────────────────────────────────────────────────
// ─── Phase success transitions ───────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────

/** Embed posted; `discordMessageId` recorded → EMBED_SENT (plan §4.3 step 2). */
export function applyEmbedSuccess(
  state: DeliveryState,
  discordMessageId: string,
  now: Date,
): DeliveryPatch {
  assertValidAttempt(state, "EMBED");
  void now;
  return {
    status: "EMBED_SENT",
    discordMessageId,
    failedPhase: null,
    attempts: 0,
    nextAttemptAt: null,
  };
}

/**
 * Transcript found (cache hit or harvest, `findCachedTranscript` — plan §4.3
 * step 3). Deliberately does NOT change `status`: there is no dedicated
 * "transcript ready" state (the plan's nine values don't have one). Instead
 * this records `chunkCount` (computed by the caller from `chunkTranscript`,
 * U2 — out of this module's scope) so `nextAction()` below can tell
 * "resolve_transcript" and "create_thread" apart purely from whether
 * `chunkCount` is set, without a tenth status value.
 */
export function applyTranscriptFound(
  state: DeliveryState,
  chunkCount: number,
  now: Date,
): DeliveryPatch {
  assertValidAttempt(state, "TRANSCRIPT");
  void now;
  if (!Number.isInteger(chunkCount) || chunkCount < 1) {
    throw new Error(`deliver: chunkCount must be a positive integer, got ${chunkCount}`);
  }
  return {
    chunkCount,
    failedPhase: null,
    attempts: 0,
    nextAttemptAt: null,
  };
}

/**
 * Thread created; `threadId` recorded → THREAD_CREATED (plan §4.3 step 4).
 * `chunksSent` is deliberately left untouched: it is already 0 (the row's
 * default) the first time a thread is created, and this function's
 * precondition (`assertValidAttempt`, phase THREAD) forbids calling it a
 * second time for the same delivery — a message can hold only one thread
 * (plan §4.3 step 4), so a thread-create is a once-only success.
 */
export function applyThreadSuccess(state: DeliveryState, threadId: string, now: Date): DeliveryPatch {
  assertValidAttempt(state, "THREAD");
  void now;
  return {
    status: "THREAD_CREATED",
    threadId,
    failedPhase: null,
    attempts: 0,
    nextAttemptAt: null,
  };
}

/**
 * Chunk `index` sent successfully → advances `chunksSent`, and COMPLETE once
 * every chunk has landed (plan §4.3 step 5: "incrementing chunksSent AFTER
 * each successful send"). `index` MUST equal the row's current `chunksSent`
 * — chunks are sent (and therefore recorded) strictly in order, which is
 * what makes a resume from `chunksSent` correct rather than merely
 * plausible.
 */
export function applyChunkSuccess(
  state: DeliveryState,
  index: number,
  chunkCount: number,
  now: Date,
): DeliveryPatch {
  assertValidAttempt(state, "CHUNKS");
  if (index !== state.chunksSent) {
    throw new Error(
      `deliver: chunk ${index} sent out of order — expected ${state.chunksSent} (chunks must be sent strictly in order for chunksSent-based resume to be correct)`,
    );
  }
  const chunksSent = index + 1;
  const done = chunksSent >= chunkCount;
  return {
    chunksSent,
    failedPhase: null,
    attempts: 0,
    nextAttemptAt: null,
    status: done ? "COMPLETE" : "THREAD_CREATED",
    completedAt: done ? now : null,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// ─── ASR / transcript-wait handling (plan §4.5) ─────────────────────────
// ─────────────────────────────────────────────────────────────────────────

/**
 * No cached transcript yet — post the embed anyway (already done by the
 * time this runs), keep waiting (plan §4.5 step 2). The caller is
 * responsible for calling `enqueueTranscription` (lib/queue.ts) — a queue
 * write, out of this pure function's scope — this only records the wait.
 */
export function applyTranscriptMiss(state: DeliveryState, now: Date): DeliveryPatch {
  assertValidAttempt(state, "TRANSCRIPT");
  return {
    status: "AWAITING_TRANSCRIPT",
    failedPhase: "TRANSCRIPT",
    nextAttemptAt: new Date(now.getTime() + TRANSCRIPT_RETRY_DELAY_MS),
    lastErrorKind: "transcript_miss",
    lastErrorCode: null,
    lastErrorAt: now,
  };
}

/**
 * Today's ASR budget is exhausted (`AsrBudgetExhaustedError` /
 * `isAsrBudgetExhaustedReason`, lib/transcribe-budget.ts). Reuses
 * `nextAsrBudgetResetAt` (lib/inspiration/asr-budget.ts) VERBATIM rather than
 * re-deriving the UTC-day boundary — the exact reuse the plan calls for
 * (§4.5 step 3). This function is structurally incapable of writing
 * `TranscriptCache`, `unEnrichable`, or `asrDeferredUntil`: it has no import
 * of `@/lib/prisma` and touches nothing but the `DeliveryPatch` it returns.
 */
export function applyAsrBudgetExhausted(state: DeliveryState, now: Date): DeliveryPatch {
  assertValidAttempt(state, "TRANSCRIPT");
  return {
    status: "AWAITING_TRANSCRIPT",
    failedPhase: "TRANSCRIPT",
    nextAttemptAt: nextAsrBudgetResetAt(now),
    lastErrorKind: "asr_budget_exhausted",
    lastErrorCode: null,
    lastErrorAt: now,
  };
}

/** True once `ASR_WAIT_DEADLINE_MS` has elapsed since the row was claimed. */
export function isAsrDeadlineExceeded(state: DeliveryState, now: Date): boolean {
  return now.getTime() - state.claimedAt.getTime() >= ASR_WAIT_DEADLINE_MS;
}

/**
 * The 24 h ASR wait deadline has passed with no transcript (plan §4.5 step
 * 4) → FAILED_TERMINAL, `failedPhase = TRANSCRIPT`. The embed stays up —
 * this patch never touches `discordMessageId`.
 *
 * ⚠️ PLAN GAP, flagged rather than silently resolved: §4.5 step 4 says to
 * "post ONE thread message" here, but §4.3 step 4 gates thread creation on
 * HAVING a transcript — which this path, by definition, never got. No
 * thread can exist to post into. This function only performs the STATE
 * transition; a future caller (worker unit) must decide what "post ONE
 * thread message" actually means when there is no thread — most likely a
 * plain channel message near the embed instead. See the U5 report for the
 * full note.
 */
export function applyAsrDeadlineExceeded(state: DeliveryState, now: Date): DeliveryPatch {
  if (!isAsrDeadlineExceeded(state, now)) {
    throw new Error("deliver: applyAsrDeadlineExceeded called before the 24h ASR wait deadline");
  }
  return {
    status: "FAILED_TERMINAL",
    failedPhase: "TRANSCRIPT",
    nextAttemptAt: null,
    completedAt: now,
    lastErrorKind: "asr_deadline_exceeded",
    lastErrorAt: now,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// ─── Resume decision — "what happens next" (plan §4.2, §8.2) ───────────
// ─────────────────────────────────────────────────────────────────────────

export type NextAction =
  | { readonly type: "send_embed" }
  | { readonly type: "resolve_transcript" }
  | { readonly type: "create_thread" }
  | { readonly type: "send_chunk"; readonly index: number }
  | { readonly type: "give_up_transcript" }
  | { readonly type: "reconcile"; readonly phase: DeliveryPhase }
  | { readonly type: "blocked" }
  | { readonly type: "wait"; readonly until: Date }
  | { readonly type: "done" };

/**
 * THE single resume authority. Always branches on the progress columns
 * (`discordMessageId`/`threadId`/`chunksSent`/`chunkCount`) and
 * `failedPhase`, never on `status` in isolation for a RETRYABLE/
 * UNKNOWN_SEND_RESULT row — exactly the property the plan calls out (§4.2):
 * "the delivery code branches on the three progress columns and never on
 * `status`." `status` is still read here, but only to pick which BRANCH of
 * that progress-column logic applies (e.g. "is this row even active"),
 * never to infer WHICH phase to resume — that always comes from
 * `failedPhase` (for RETRYABLE/UNKNOWN_SEND_RESULT) or the shape of the
 * progress columns (for the fresh-forward states).
 */
export function nextAction(state: DeliveryState, now: Date): NextAction {
  switch (state.status) {
    case "CLAIMED":
      return { type: "send_embed" };

    case "EMBED_SENT":
    case "AWAITING_TRANSCRIPT": {
      if (state.chunkCount !== null) {
        // Transcript already resolved (applyTranscriptFound ran) — the next
        // step is always creating the thread, regardless of which of these
        // two statuses got us here.
        return { type: "create_thread" };
      }
      if (state.status === "AWAITING_TRANSCRIPT") {
        if (isAsrDeadlineExceeded(state, now)) return { type: "give_up_transcript" };
        if (state.nextAttemptAt !== null && state.nextAttemptAt > now) {
          return { type: "wait", until: state.nextAttemptAt };
        }
      }
      return { type: "resolve_transcript" };
    }

    case "THREAD_CREATED": {
      if (state.chunkCount !== null && state.chunksSent >= state.chunkCount) {
        // Defensive: every chunk landed but the row wasn't flipped to
        // COMPLETE (shouldn't happen — applyChunkSuccess does that itself —
        // but resuming here must never re-send a chunk that's already sent).
        return { type: "done" };
      }
      return { type: "send_chunk", index: state.chunksSent };
    }

    case "RETRYABLE": {
      if (state.nextAttemptAt !== null && state.nextAttemptAt > now) {
        return { type: "wait", until: state.nextAttemptAt };
      }
      switch (state.failedPhase) {
        case "EMBED":
          return { type: "send_embed" };
        case "THREAD":
          return { type: "create_thread" };
        case "TRANSCRIPT":
          return isAsrDeadlineExceeded(state, now)
            ? { type: "give_up_transcript" }
            : { type: "resolve_transcript" };
        case "CHUNKS":
          return { type: "send_chunk", index: state.chunksSent };
        case null:
          throw new Error("deliver: RETRYABLE row has no failedPhase — cannot resume");
      }
      break;
    }

    case "UNKNOWN_SEND_RESULT": {
      // nextAttemptAt === null is how applyFailureResult marks "the one
      // automatic retry is used up" — see its ambiguous-outcome branch.
      if (state.nextAttemptAt === null) {
        if (state.failedPhase === null) {
          throw new Error("deliver: UNKNOWN_SEND_RESULT row has no failedPhase — cannot reconcile");
        }
        return { type: "reconcile", phase: state.failedPhase };
      }
      if (state.nextAttemptAt > now) return { type: "wait", until: state.nextAttemptAt };
      switch (state.failedPhase) {
        case "EMBED":
          return { type: "send_embed" };
        case "THREAD":
          return { type: "create_thread" };
        case "CHUNKS":
          return { type: "send_chunk", index: state.chunksSent };
        case "TRANSCRIPT":
        case null:
          // Transcript resolution never reports "ambiguous" (it's a cache
          // lookup, not a Discord HTTP call) — unreachable in practice, but
          // fail loud rather than silently resolving_transcript on a phase
          // that can't have produced this state.
          throw new Error(
            `deliver: UNKNOWN_SEND_RESULT with unexpected failedPhase=${state.failedPhase ?? "null"}`,
          );
      }
      break;
    }

    case "BLOCKED_PERMISSION":
      return { type: "blocked" };

    case "COMPLETE":
    case "FAILED_TERMINAL":
      return { type: "done" };
  }
}

// ═══════════════════════════════════════════════════════════════════════
// ─── DB glue — the ONE place this file touches Prisma ───────────────────
// ═══════════════════════════════════════════════════════════════════════
// Claim-then-send (plan §4.3 step 1): insert the CLAIMED row and let the
// caller COMMIT it (Prisma's `create` auto-commits outside an explicit
// transaction) BEFORE any Discord call — a Prisma transaction cannot
// atomically commit an HTTP request, so this is deliberately not wrapped in
// one. The `@@unique([feedConfigId, mediaIdentity])` constraint (U1) is the
// actual race-proofing: a concurrent claimer gets P2002 and this translates
// that into a clean "already claimed" result, mirroring
// worker/daily-discord-digest.ts's atomic claim and lib/platform-org.ts's
// `isUniqueViolation` helper.

/** Provenance-only fields (plan §3: "never part of a key"). Two different
 *  `sourceType`/`sourceId` pairs sharing the same `mediaIdentity` collide on
 *  the SAME row — proven by `claimTrendDelivery`'s test for the TrendVideo /
 *  PublicCreatorVideo double-source case. */
export interface ClaimInput {
  feedConfigId: string;
  mediaIdentity: string;
  sourceType: "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO";
  sourceId: string;
  postUrl: string;
  /** BACKFILL / BACKFILL_NO_TRANSCRIPT come from the one-off
   *  scripts/discord-backfill-inspiration.ts. BACKFILL_NO_TRANSCRIPT is the
   *  one trigger that changes delivery: the transcript phase completes the
   *  row instead of running ASR (worker/trending-drops.ts). */
  trigger: "SCHEDULED" | "MANUAL" | "BACKFILL" | "BACKFILL_NO_TRANSCRIPT";
}

const NONCE_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

/** Mints a `NONCE_LENGTH`-char base36 nonce using `crypto.randomBytes` (not
 *  `Math.random`) — collision-resistant even under heavy concurrent claiming,
 *  and fixed-length (no `Math.random().toString(36)` leading-zero-truncation
 *  hazard, which every other Math.random-based id in this repo accepts
 *  because none of them need a GUARANTEED length; this one does, to stay
 *  provably under Discord's 25-char nonce ceiling once a chunk index is
 *  appended — see `buildChunkNonce`). */
export function mintNonce(): string {
  const bytes = randomBytes(NONCE_LENGTH);
  let out = "";
  for (let i = 0; i < NONCE_LENGTH; i++) {
    out += NONCE_ALPHABET[bytes[i] % NONCE_ALPHABET.length];
  }
  return out;
}

/**
 * The per-chunk nonce (plan §4.4: chunk `i` sends `${nonce}${i.toString(36)}`).
 * `NONCE_LENGTH` (16) + a base36 chunk index comfortably fits
 * `DISCORD_NONCE_MAX_LENGTH` (25) for any chunk count under 36^8 — this
 * function THROWS rather than silently truncating if that ever isn't true,
 * because a truncated nonce could collide with a DIFFERENT chunk's nonce.
 */
export function buildChunkNonce(nonce: string, index: number): string {
  const chunkNonce = `${nonce}${index.toString(36)}`;
  if (chunkNonce.length > DISCORD_NONCE_MAX_LENGTH) {
    throw new Error(
      `deliver: chunk nonce "${chunkNonce}" (${chunkNonce.length} chars) exceeds Discord's ${DISCORD_NONCE_MAX_LENGTH}-char limit`,
    );
  }
  return chunkNonce;
}

/** Pure builder for the claim insert's data — separated from the actual
 *  `create()` call so the SHAPE of what gets claimed is independently
 *  testable without a database. */
export function buildClaimData(
  input: ClaimInput,
  now: Date,
  nonce: string = mintNonce(),
): Prisma.DiscordTrendDeliveryUncheckedCreateInput {
  return {
    feedConfigId: input.feedConfigId,
    mediaIdentity: input.mediaIdentity,
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    postUrl: input.postUrl,
    trigger: input.trigger,
    nonce,
    status: "CLAIMED",
    claimedAt: now,
  };
}

export type ClaimResult<TDelivery> =
  | { readonly claimed: true; readonly delivery: TDelivery }
  | { readonly claimed: false; readonly reason: "already_claimed" };

/** Duck-typed Prisma unique-violation check — mirrors
 *  lib/platform-org.ts's `isUniqueViolation` (same repo convention, kept
 *  duck-typed so a plain `{ code: "P2002" }` test double works without
 *  constructing a real `Prisma.PrismaClientKnownRequestError`). */
function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "P2002"
  );
}

/** The minimal Prisma surface this needs — lets a test pass a bare
 *  `{ discordTrendDelivery: { create: vi.fn() } }` instead of a full client. */
export type TrendDeliveryDb = Pick<PrismaClient, "discordTrendDelivery">;

/**
 * Claim one `(feedConfigId, mediaIdentity)` slot. Returns `claimed: false`
 * (never throws) when another caller already holds it — the P2002 race path
 * every double-post scenario in plan §4.6 routes through, including the
 * cron-lock-expiry-mid-sweep case and the `/trending`-races-cron case (both
 * write this same table, so the SAME constraint closes both).
 */
export async function claimTrendDelivery(
  db: TrendDeliveryDb,
  input: ClaimInput,
  now: Date = new Date(),
): Promise<ClaimResult<Awaited<ReturnType<PrismaClient["discordTrendDelivery"]["create"]>>>> {
  try {
    const delivery = await db.discordTrendDelivery.create({ data: buildClaimData(input, now) });
    return { claimed: true, delivery };
  } catch (err) {
    if (isUniqueViolation(err)) return { claimed: false, reason: "already_claimed" };
    throw err;
  }
}
