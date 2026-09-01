/**
 * PLATFORM DEGRADED NOTICE — an ADVISORY banner. It is NOT a kill switch.
 *
 * ⚠️ DO NOT CONFUSE THIS WITH `POSTING_PAUSED` (lib/posting/maintenance.ts).
 * That one is the publish KILL SWITCH: every route that would enqueue a
 * publish returns 503 and the worker refuses to publish at all, on EVERY
 * platform. This flag changes NO behaviour anywhere. It renders one row in
 * the app shell and nothing else. Publishing, scheduling, the worker and the
 * retry schedule all carry on exactly as they do with the flag unset.
 *
 * WHY IT EXISTS (2026-09-01)
 * ──────────────────────────
 * Two third-party limits landed at once, both at our publishing provider and
 * neither of them the creator's account:
 *   - TikTok answers `reached_active_user_cap` — a cap on how many DISTINCT
 *     creators may post through the provider's TikTok app in a rolling window,
 *     shared by every customer of theirs. Post for Me confirmed TikTok only
 *     lets them request an increase AFTER the limit is hit.
 *   - YouTube answers 429 `Video Uploads per day` — a quota on the provider's
 *     own Google Cloud project, likewise shared across their customers.
 * Instagram and Facebook are unaffected, and failed targets retry on their own
 * bounded schedule. So the honest message is "these two may fail", not
 * "posting is off" — and the copy must never suggest the creator's account is
 * restricted, which is the wrong conclusion and pure support load.
 *
 * WHY AN ENV VAR, READ SERVER-SIDE
 * ────────────────────────────────
 * Same reasoning as `POSTING_PAUSED`: one synchronous read that cannot fail,
 * threaded from app/layout.tsx down as a prop. NOT a `NEXT_PUBLIC_` var — a
 * server read is the single source of truth, and a client var would be baked
 * into the bundle at build time and could disagree with the server.
 *
 * UNSET MEANS HIDDEN. Only the literal string "true" shows the banner, so
 * shipping this code changes nothing until somebody sets the var.
 *
 * ⚠️ HOW TO TURN THE NOTICE OFF (once the limits clear)
 * ─────────────────────────────────────────────────────
 *   Vercel → project `ripple-ugc` → Settings → Environment Variables →
 *   delete `PLATFORM_DEGRADED` (or set it to `false`), then REDEPLOY.
 *   A Vercel env change does NOT reach an already-running deployment, so the
 *   redeploy is required. Nothing else changes and no code is reverted.
 *   The worker never reads this flag, so Railway needs no action.
 *
 * To turn it ON, set `PLATFORM_DEGRADED=true` the same way and redeploy.
 */

/** Env flag name. Only the exact string `"true"` shows the notice. */
export const PLATFORM_DEGRADED_ENV = "PLATFORM_DEGRADED";

/**
 * True while the TikTok/YouTube advisory notice should be shown.
 *
 * Read per call, never captured at module load, so a redeployed process picks
 * up the new value immediately.
 */
export function isPlatformDegraded(): boolean {
  return process.env[PLATFORM_DEGRADED_ENV] === "true";
}
