/**
 * "Send daily Discord digest NOW" — the org-level manual trigger.
 *
 * Instead of waiting for the 08:00 cron, a leader (brand OR community) can fire
 * the exact same sweep on demand. It reuses runDailyDiscordDigest with:
 *   - brandId scoped to the CALLER'S own org (a caller can never fan out sends
 *     to other orgs — the only org they can trigger is their own);
 *   - force=true so a creator already sent today STILL re-delivers (the cron's
 *     per-day idempotency is bypassed for this explicit manual action).
 *
 * The sweep is import-safe outside the worker: it only touches prisma + the
 * Discord HTTP API (no Redis/BullMQ), same deps as the per-creator test route.
 * Runs inline in the Next.js request (small org scale; well under the timeout).
 */
import { NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { checkRateLimit } from "@/lib/rate-limit";
import { runDailyDiscordDigest } from "@/worker/daily-discord-digest";

/**
 * ⛳ THE COOLDOWN, AND WHY IT IS NOT OPTIONAL HERE.
 *
 * This route runs the whole org sweep INLINE with `force: true`, and `force` is
 * exactly what drops the once-a-day precondition (worker/daily-discord-digest.ts:
 * the claim becomes unconditional). So two POSTs — a double-click, a browser
 * retry on a slow inline response, or two leaders of the same org pressing the
 * button at once — deliver EVERY member's digest twice within a second, up to
 * `DIGEST_SENDS_PER_RUN_CAP` (1000).
 *
 * Keyed on the ORG, not the caller, so two different leaders of one org share
 * the budget — the thing being protected is the roster's inbox, not a session.
 *
 * `failClosed`, matching lib/portfolio/rate-limit.ts's stated rule: each call
 * spends real, externally-metered Discord API calls on every member of the org,
 * so a Redis outage must not silently remove the ceiling.
 *
 * The window is the same shape the subsystem already uses for a human-repeatable
 * fan-out (`/trending` takes a 300 s Redis NX cooldown,
 * lib/discord/commands/handle.ts).
 */
const SEND_DIGEST_COOLDOWN_SEC = 300;

export async function POST() {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const rl = await checkRateLimit(`send-digest-now:${brandId}`, {
    maxRequests: 1,
    windowSec: SEND_DIGEST_COOLDOWN_SEC,
    failClosed: true,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      {
        ok: false,
        error: `Digests were already sent for this org just now. Try again in ${rl.retryAfterSec} seconds.`,
      },
      { status: 429 },
    );
  }

  try {
    const summary = await runDailyDiscordDigest(new Date(), {
      force: true,
      brandId: brandId!,
    });
    return NextResponse.json({ ok: true, ...summary });
  } catch (err) {
    console.error(
      "[send-digest-now] sweep failed:",
      err instanceof Error ? err.message : err,
    );
    return NextResponse.json(
      { ok: false, error: "Could not send digests" },
      { status: 500 },
    );
  }
}
