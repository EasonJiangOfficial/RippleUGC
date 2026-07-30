/**
 * Dead-creator-handle marking — soft-failures like Looter2
 * `status=false … This account does not exist` used to stay scrape
 * candidates forever and re-bill RapidAPI on every rotation / daily-sync /
 * profile-backfill turn.
 *
 * This module owns the PURE decision (no I/O — {@link decideHandleDeadStateUpdate})
 * of what a PublicCreator's handle-dead-state should become after one fresh
 * scrape attempt, plus the best-effort DB read/write wrapper
 * ({@link recordHandleScrapeAttempt}) that applies it. Consumers: the
 * scrape-failure / scrape-success paths in
 * `lib/scrape/refresh-public-creator.ts` and `lib/popular-creator-sync.ts`,
 * which call {@link recordHandleScrapeAttempt} once per attempt using the
 * classification from {@link classifyHandleScrapeSignal}.
 *
 * Follows `lib/inspiration/thumbnail-dead-state.ts` EXACTLY — that module
 * exists because sampled rows gave inconsistent signals across runs, so one
 * observation is never enough. Same invariants apply here:
 *
 *   - N consecutive confirmations spaced in real time
 *   - any non-confirming signal resets the streak
 *   - never delete content
 *   - reversible (a later alive signal clears handleDeadAt)
 *
 * Three signal classes (do NOT conflate them — measured against production
 * soft-failure logs, 2026-07-27):
 *   1. "This account does not exist" (Instagram/Looter2), or TikTok
 *      tiktok-api23's "Could not resolve secUid for @X" (its own
 *      user-lookup-came-back-empty signal — 2026-07-29) → terminal-eligible
 *      (confirmed-gone)
 *   2. "This account is a restricted profile" → EXISTS+PRIVATE — NEVER
 *      count as dead (maps to "alive"; clears an already-set marker)
 *   3. timeout / network / budget / rate-limit / "0 videos" → proves
 *      nothing — never count (indeterminate resets a streak;
 *      budget/billing is skipped entirely). "0 videos" in particular is a
 *      real account that simply hasn't posted — never terminal.
 *
 * Separation IN TIME, not just separate invocations: requiring 3 CONSECUTIVE
 * confirmed-gone signals only guards against a single bad attempt if those
 * attempts are actually spread out in real time.
 * {@link HANDLE_DEAD_MIN_ATTEMPT_SPACING_MS} is that guard.
 */
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";

/**
 * How many independent, SEPARATELY-RUN scrape attempts must each
 * independently get a confirmed-gone ("account does not exist") signal
 * before a PublicCreator is actually marked handle-dead. Deliberately > 1.
 */
export const HANDLE_DEAD_CONFIRMATIONS_REQUIRED = 3;

/**
 * Minimum real-world time that must separate two COUNTED confirmed-gone
 * signals within one confirmation streak. Same rationale as
 * THUMBNAIL_DEAD_MIN_ATTEMPT_SPACING_MS: 20h is less than 24h (so a ~6h
 * cadence cron always clears it on its next eligible tick) but longer than
 * any transient outage. 3 confirmations therefore take a minimum of ~40h.
 */
export const HANDLE_DEAD_MIN_ATTEMPT_SPACING_MS = 20 * 60 * 60 * 1000;

/**
 * Shared Prisma filter every scrape-selection query MUST include.
 * A flag nothing reads saves no money — export the fragment so call sites
 * cannot drift from a hand-rolled `{ handleDeadAt: null }` copy.
 */
export const HANDLE_ALIVE_WHERE = {
  handleDeadAt: null,
} as const satisfies Prisma.PublicCreatorWhereInput;

/** The handle-dead columns as currently stored on a PublicCreator row. */
export interface HandleDeadStateSnapshot {
  handleDeadAt: Date | null;
  handleDeadReason: string | null;
  handleDeadConfirmedCount: number;
  handleDeadLastAttemptAt: Date | null;
}

/** The handle-dead columns to persist after applying one attempt's outcome. */
export interface HandleDeadStateUpdate {
  handleDeadAt: Date | null;
  handleDeadReason: string | null;
  handleDeadConfirmedCount: number;
  handleDeadLastAttemptAt: Date | null;
  /** False when nothing about the row's handle-dead-state actually changes. */
  changed: boolean;
}

/**
 * Outcome of ONE scrape / profile-lookup attempt for a creator handle.
 *
 *   - "skipped"         → no-op (budget denial, billing 402, lock miss). Must
 *     not affect the confirmation streak either way.
 *   - "alive"           → the handle is (or becomes) provably real: successful
 *     scrape OR an EXISTS+PRIVATE restricted/private signal. Clears
 *     handleDeadAt and resets the streak.
 *   - "indeterminate"   → carries no information about the handle (timeout,
 *     network, ambiguous "all strategies failed"). Resets the streak but
 *     does NOT undo an already-confirmed handleDeadAt.
 *   - "confirmed-gone"  → provider explicitly said the account does not exist.
 */
export type HandleScrapeOutcome =
  | { kind: "skipped" }
  | { kind: "alive" }
  | { kind: "indeterminate" }
  | { kind: "confirmed-gone"; reason: string };

/**
 * Classify a scrape / profile error message into a {@link HandleScrapeOutcome}.
 *
 * Pure — no I/O. The three signal classes from the module doc are the
 * ONLY paths that return confirmed-gone or alive-via-existence; everything
 * else is either skipped (budget/billing) or indeterminate.
 */
export function classifyHandleScrapeSignal(
  errMsg: string | null | undefined,
): HandleScrapeOutcome {
  if (!errMsg || !errMsg.trim()) {
    return { kind: "indeterminate" };
  }
  const m = errMsg.toLowerCase();

  // Budget / billing — our plan, not the creator. Must not advance OR reset.
  if (
    m.includes("budget exhausted") ||
    m.includes("payment required") ||
    /(?:status|http|code)\W{0,12}(?<![0-9])402(?![0-9])|\((?<![0-9])402(?![0-9])\)/i.test(
      errMsg,
    )
  ) {
    return { kind: "skipped" };
  }

  // Post-level negatives prove nothing about the HANDLE.
  if (m.includes("this post does not exist")) {
    return { kind: "indeterminate" };
  }

  // EXISTS+PRIVATE — the account is real. Must NEVER count as dead, and
  // must UN-mark a previously-confirmed dead handle (Instagram restricted
  // profiles and ordinary private accounts).
  if (
    m.includes("restricted profile") ||
    m.includes("this account is private") ||
    m.includes("account is private") ||
    m.includes("user is private")
  ) {
    return { kind: "alive" };
  }

  // Real negatives — terminal-eligible.
  if (
    m.includes("this account does not exist") ||
    m.includes("user does not exist") ||
    m.includes("user_id does not exist") ||
    m.includes("user not found") ||
    m.includes("not a valid user") ||
    // TikTok (tiktok-api23): scrapeFromRapidApi's /api/user/info step
    // throws exactly `Could not resolve secUid for @<username>` ONLY when
    // that request came back 2xx with no `userInfo.user.secUid` in the
    // body — i.e. tiktok-api23's own username lookup came back empty, the
    // TikTok-side equivalent of Looter2's "this account does not exist".
    // Deliberately NOT matching the outer "Could not scrape @X. All
    // strategies failed: ..." wrapper text itself (lib/scrape/tiktok-
    // inspiration.ts) — that wrapper also fires for rate-limits, 402/407,
    // budget exhaustion, and "0 videos" (a real account that simply hasn't
    // posted), none of which say anything about the handle existing.
    m.includes("could not resolve secuid")
  ) {
    return {
      kind: "confirmed-gone",
      reason: errMsg.length > 240 ? `${errMsg.slice(0, 237)}...` : errMsg,
    };
  }

  return { kind: "indeterminate" };
}

/**
 * PURE decision: given a row's current handle-dead-state and the outcome of
 * ONE fresh scrape attempt, compute the next state. Fully deterministic —
 * `now` is injected so unit tests need not fake global time.
 */
export function decideHandleDeadStateUpdate(
  current: HandleDeadStateSnapshot,
  outcome: HandleScrapeOutcome,
  now: Date = new Date(),
): HandleDeadStateUpdate {
  if (outcome.kind === "skipped") {
    return { ...current, changed: false };
  }

  if (outcome.kind === "alive") {
    const changed =
      current.handleDeadAt !== null ||
      current.handleDeadReason !== null ||
      current.handleDeadConfirmedCount !== 0 ||
      current.handleDeadLastAttemptAt !== null;
    return {
      handleDeadAt: null,
      handleDeadReason: null,
      handleDeadConfirmedCount: 0,
      handleDeadLastAttemptAt: null,
      changed,
    };
  }

  if (outcome.kind === "indeterminate") {
    const changed =
      current.handleDeadConfirmedCount !== 0 ||
      current.handleDeadLastAttemptAt !== null;
    return {
      handleDeadAt: current.handleDeadAt,
      handleDeadReason: current.handleDeadReason,
      handleDeadConfirmedCount: 0,
      handleDeadLastAttemptAt: null,
      changed,
    };
  }

  // outcome.kind === "confirmed-gone"
  const lastAttempt = current.handleDeadLastAttemptAt;
  const tooSoon =
    lastAttempt !== null &&
    now.getTime() - lastAttempt.getTime() < HANDLE_DEAD_MIN_ATTEMPT_SPACING_MS;
  if (tooSoon) {
    return { ...current, changed: false };
  }

  const nextCount = current.handleDeadConfirmedCount + 1;
  const crossesThreshold = nextCount >= HANDLE_DEAD_CONFIRMATIONS_REQUIRED;
  const alreadyDead = current.handleDeadAt !== null;
  return {
    handleDeadAt: alreadyDead ? current.handleDeadAt : crossesThreshold ? now : null,
    handleDeadReason:
      alreadyDead || crossesThreshold ? outcome.reason : current.handleDeadReason,
    handleDeadConfirmedCount: nextCount,
    handleDeadLastAttemptAt: now,
    changed: true,
  };
}


/**
 * Compute the Prisma `data` fragment for one attempt, or `null` when the
 * row's handle-dead-state does not change. Callers that ALREADY hold a
 * snapshot (from their existing findUnique) should prefer this over
 * {@link recordHandleScrapeAttempt} so the fields merge into the same
 * update that stamps scrapeError / lastScrapedAt — one write, no extra
 * read that would race concurrent scrapes or steal test mocks.
 */
export function handleDeadUpdateFields(
  current: HandleDeadStateSnapshot,
  outcome: HandleScrapeOutcome,
  now: Date = new Date(),
): Omit<HandleDeadStateUpdate, "changed"> | null {
  const update = decideHandleDeadStateUpdate(current, outcome, now);
  if (!update.changed) return null;
  return {
    handleDeadAt: update.handleDeadAt,
    handleDeadReason: update.handleDeadReason,
    handleDeadConfirmedCount: update.handleDeadConfirmedCount,
    handleDeadLastAttemptAt: update.handleDeadLastAttemptAt,
  };
}

/**
 * Apply the outcome of ONE fresh scrape attempt to a PublicCreator's
 * persisted handle-dead-state. Best-effort — never throws.
 */
export async function recordHandleScrapeAttempt(
  creatorId: string,
  outcome: HandleScrapeOutcome,
): Promise<void> {
  if (outcome.kind === "skipped") return;
  try {
    const snapshot = await prisma.publicCreator.findUnique({
      where: { id: creatorId },
      select: {
        handleDeadAt: true,
        handleDeadReason: true,
        handleDeadConfirmedCount: true,
        handleDeadLastAttemptAt: true,
      },
    });
    if (!snapshot) return;
    const update = decideHandleDeadStateUpdate(snapshot, outcome);
    if (!update.changed) return;
    await prisma.publicCreator
      .update({
        where: { id: creatorId },
        data: {
          handleDeadAt: update.handleDeadAt,
          handleDeadReason: update.handleDeadReason,
          handleDeadConfirmedCount: update.handleDeadConfirmedCount,
          handleDeadLastAttemptAt: update.handleDeadLastAttemptAt,
        },
      })
      .catch(() => {});
  } catch {
    /* best-effort — never block the caller's scrape loop */
  }
}
