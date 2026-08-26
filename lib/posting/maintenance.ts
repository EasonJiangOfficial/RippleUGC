/**
 * POSTING MAINTENANCE MODE — the single publish kill switch.
 *
 * WHY IT EXISTS (2026-08-19)
 * ──────────────────────────
 * The Post for Me subscription lapsed, so `api.postforme.dev` answers every
 * publish with 401 `{"message":"Invalid or expired token"}`. Creators were
 * seeing posts fail silently. While the owner migrates to a new provider we
 * keep the product usable for PLANNING and refuse only PUBLICATION.
 *
 * ONE SWITCH, TWO ENFORCEMENT LAYERS
 * ──────────────────────────────────
 *   1. Web/API — every route that would enqueue a `publish-post` job (or move
 *      a post into SCHEDULED-for-publication / post-now) calls
 *      `assertPublishingAllowed()` and returns 503 + {@link POSTING_PAUSED_MESSAGE}.
 *      The creator's draft/plan is written first, so the plan is never lost.
 *   2. Worker — `worker/index.ts`'s publish-post processor calls
 *      `isPostingPaused()` as its FIRST statement and returns WITHOUT
 *      publishing and WITHOUT touching the post's status. This is the layer
 *      that matters: the worker runs on Railway on its own cron and would
 *      otherwise keep dispatching, making the banner a lie.
 *
 * WHY AN ENV VAR AND NOT A DB ROW
 * ───────────────────────────────
 * The same value must be read identically by the Next.js app (Vercel) and by
 * the worker (Railway), which are separate processes that share no in-memory
 * cache. An env read is synchronous, cannot fail, and cannot be wrong because
 * a Postgres read timed out. `SiteSettings.maintenanceMode` exists in the
 * schema and is toggled by the admin settings tab, but NOTHING reads it today
 * (verified: the only references are the admin form, the zod schema, and test
 * fixtures) — wiring a money/publish gate to a column with a 30 s cross-process
 * cache during an active incident is a bigger risk than an env var. Promoting
 * this switch onto that column is a good follow-up, not today's change.
 *
 * ⚠️ HOW TO TURN POSTING BACK ON
 * ──────────────────────────────
 *   1. Vercel  → project `ripple-ugc` → Settings → Environment Variables →
 *      delete `POSTING_PAUSED` (or set it to `false`), then Redeploy.
 *      A Vercel env change does NOT reach an already-running deployment, so
 *      the redeploy is required.
 *   2. Railway → each worker service → Variables → delete `POSTING_PAUSED`
 *      (or set `false`). Railway restarts the service automatically.
 *
 * Nothing else has to change, and no code has to be reverted. The switch is
 * read per call (never captured at module load), so a restarted process picks
 * up the new value immediately.
 *
 * WHAT HAPPENS TO ALREADY-SCHEDULED ROWS
 * ──────────────────────────────────────
 * NOTHING. They stay `SCHEDULED`. The worker's guard returns before the
 * atomic `SCHEDULED → PUBLISHING` claim, so no row is moved to PUBLISHING,
 * FAILED or CANCELLED. Once the switch is off, the existing overdue-recovery
 * sweep (`recoverOverdueScheduledPosts`, lib/posts/recover-scheduled.ts)
 * re-enqueues every overdue SCHEDULED row with a fresh job id and they publish
 * normally. A FAILED row would have needed manual rescheduling — that is
 * exactly the outcome this guard's placement avoids.
 */

/** Env flag name. Only the exact string `"true"` engages the pause. */
export const POSTING_PAUSED_ENV = "POSTING_PAUSED";

/**
 * The one sentence a creator sees when a publish action is refused. Plain,
 * calm, and it names what survives — never a silent no-op, never a raw 500.
 */
export const POSTING_PAUSED_MESSAGE =
  "Posting is paused for maintenance. Your plan is saved, and nothing you have scheduled is lost. Scheduling and posting will work again in a few hours.";

/** HTTP status every paused publish refusal returns. */
export const POSTING_PAUSED_STATUS = 503;

/**
 * True while publication is paused platform-wide.
 *
 * Read per call, NOT captured at module load, so a process restart (or a test
 * that sets the env) takes effect immediately. Only the literal string `"true"`
 * engages it: a brake must be PULLED, never engaged by a typo or a stray value.
 */
export function isPostingPaused(): boolean {
  return process.env[POSTING_PAUSED_ENV] === "true";
}

/** Thrown by {@link assertPublishingAllowed}. Carries the creator-facing copy. */
export class PostingPausedError extends Error {
  readonly status = POSTING_PAUSED_STATUS;
  constructor() {
    super(POSTING_PAUSED_MESSAGE);
    this.name = "PostingPausedError";
  }
}

/**
 * Refuse a publish/schedule action while posting is paused. Call this at the
 * point where a route decides to PUBLISH — never before the draft/plan is
 * saved, so the creator keeps their work.
 */
export function assertPublishingAllowed(): void {
  if (isPostingPaused()) throw new PostingPausedError();
}

/**
 * `{ error, code }` body for a paused refusal, matching the `{ error }` shape
 * every posts route already returns so existing client toasts surface it
 * verbatim with no per-call-site UI work.
 */
export function postingPausedResponseBody(): {
  error: string;
  code: "POSTING_PAUSED";
} {
  return { error: POSTING_PAUSED_MESSAGE, code: "POSTING_PAUSED" };
}
