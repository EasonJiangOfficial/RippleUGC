/**
 * Shared scheduling layer — EXTENSION POINTS (inert).
 *
 * Both functions here are deliberate NO-OPS. They exist so that the Ripple V2
 * credit system has exactly ONE place to attach per concern, instead of
 * needing an edit at each of the six `ScheduledPost` creators.
 *
 * Nothing in this file may import `next/*`, `next-auth` or `@/lib/plan` —
 * see the boundary note in `./types.ts`.
 */
import type { ScheduleIntent } from "./types";

/**
 * ⛳ EXTENSION POINT 1 of 3 — CREDIT PRE-CHECK / RESERVATION.
 *
 * Called by `createScheduledPostRow` / `createScheduledPostRows` immediately
 * BEFORE the row insert, for every one of the six creators. A future
 * implementation refuses here (throw a typed `InsufficientCreditsError`) and
 * nothing is written.
 *
 * INERT TODAY: returns immediately. It performs no I/O, so wrapping the
 * existing creators in it is byte-for-byte behaviour-preserving.
 *
 * ⚠️ THREE THINGS THE IMPLEMENTER MUST KNOW BEFORE MAKING THIS DO ANYTHING:
 *
 * 1. **Two callers run this INSIDE a transaction, one of them under an
 *    advisory lock.** `CREATOR_API` and `DRIVE_BATCH_IMPORT` create their row
 *    through `createManagedUltraPost`, which holds a Postgres advisory lock
 *    for the snap+insert; `DRIVE_WATCH_WORKER` runs inside a
 *    `$transaction({ maxWait: 5s, timeout: 10s })`. Slow I/O (an HTTP call, a
 *    Redis round-trip) here will blow that timeout and, on the managed path,
 *    serialise every creator on the campaign. A debit that must be
 *    transactional needs the caller's `tx` handle plumbed through — it is NOT
 *    available on the intent today, and adding it is a deliberate decision,
 *    not an oversight.
 *
 * 2. **Two origins are worker-cron-driven, not user-driven.**
 *    `PLANNER_DAILY_ROWS` is reached from `runDailyDiscordDigest` via
 *    `prepareCreatorForDigest`, and `ULTRA_SCRIPT_DROP` from the 07:00 UTC
 *    cron. A naive "creating a row costs a credit" rule would start silently
 *    charging users from a Discord digest. Gate on `intent.hasVideo` (which
 *    mirrors what the existing daily quota already counts) or on
 *    `intent.origin`, not on "a row was created".
 *
 * 3. **Fail CLOSED.** Every existing budget/quota guard in this repo
 *    (`lib/scrape/looter2-budget.ts`, `lib/rate-limit.ts`, the ASR budget)
 *    fails OPEN on a Redis error, and `lib/usage/meter.ts` is explicitly
 *    lossy. None of them is a debit primitive. Follow the escrow pattern
 *    instead (`lib/escrow/ledger.ts`: append-only signed entries +
 *    `idempotencyKey @unique` + a `version` CAS on the cached balance), which
 *    fails closed.
 */
export async function assertSchedulingAllowed(
  _intent: ScheduleIntent,
): Promise<void> {
  // INERT. See docblock. Do not add behaviour here without reading it.
}

/**
 * ⛳ EXTENSION POINT 2 of 3 — CREDIT DEBIT COMMIT.
 *
 * Called immediately AFTER a successful insert, with the ids that were
 * actually created (one for `create`, N for the planner's `createMany`).
 *
 * INERT TODAY: no-op.
 *
 * ⚠️ Note the compensating deletes that already exist upstream: the ULTRA
 * script drop deletes its just-created row if `linkReferenceVideo` fails
 * (`lib/ultra/script-drop.ts`), and the Drive watch worker can delete the
 * Video (cascading to the post) on a provably-rolled-back transaction. A
 * debit recorded here must therefore be reversible/idempotent, keyed on the
 * post id, or the user is charged for a row that no longer exists.
 */
export async function recordScheduledPostsCreated(
  _intent: ScheduleIntent,
  _postIds: readonly string[],
): Promise<void> {
  // INERT. See docblock.
}
