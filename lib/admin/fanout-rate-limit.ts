/**
 * lib/admin/fanout-rate-limit.ts — the ONE ceiling on admin fan-out buttons.
 *
 * Every route under /api/admin/inspiration that a person can press to start
 * EXTERNALLY-METERED work — RapidAPI / scraper / enrichment calls, a queue
 * fan-out that becomes those calls — takes its per-admin ceiling from here.
 *
 * ## WHY THIS IS A MODULE AND NOT SIX COPIES OF EIGHT LINES
 *
 * It was six copies of eight lines. `checkRateLimit` fails OPEN by default, so
 * the `failClosed: true` that makes the ceiling real is something each copy had
 * to remember, and exactly ONE of the six did (`bulk-enrich-creators`). The
 * other five — `sync-popular-creators`, `backfill-mediaurls`,
 * `discover-formats`, `seed-trend-from-creators` and `sync-group-inspiration` —
 * looked identical and behaved differently: on a Redis blip their limiter did
 * not degrade, it DISAPPEARED. Every call admitted, an admin holding the
 * refresh button (or a client retrying) driving unbounded metered spend, with
 * nothing telling anyone the ceiling was gone.
 *
 * That is the shape of defect this file exists to make impossible: a new
 * fan-out button cannot forget the flag, because the flag is not at the call
 * site. Adding a sibling route means calling this function, and there is no
 * parameter for failing open.
 *
 * ## THE PROJECT RULE THIS APPLIES
 *
 * lib/portfolio/rate-limit.ts:9-11 — endpoints that spend real money or
 * infrastructure per call use `failClosed`. These routes spend more per call
 * than the auth routes that already had it.
 *
 * ⚠️ The cost of failing closed is that a Redis outage makes these buttons
 * answer 429 rather than run. That is the correct direction for a manual
 * admin fan-out: it is retried by pressing the button again, and the work is
 * also on a cron. There is no correct direction in which unbounded external
 * billing is the safer failure.
 */
import { NextResponse } from "next/server";
import { checkRateLimit } from "@/lib/rate-limit";

/** The per-admin window every fan-out button shares. */
const WINDOW_SEC = 60;

/**
 * Take one slot of `action`'s ceiling for `userId`.
 *
 * Returns a ready-to-return 429 `NextResponse` when the caller must be
 * refused, or `null` when the request may proceed — so a route reads:
 *
 *     const limited = await adminFanOutRateLimit("discover-formats", userId);
 *     if (limited) return limited;
 *
 * `action` is the key segment, kept byte-identical to the keys these routes
 * already used (`admin-<action>:<userId>`) so no live window is reset by
 * moving them here.
 *
 * `userId` is `string | null` because that is what `requireAdmin()` returns and
 * what the six call sites interpolated before — TypeScript cannot narrow it
 * past the `if (error) return error` guard. A null collapses every caller onto
 * one key, which is stricter, not looser, and is unchanged behaviour.
 */
export async function adminFanOutRateLimit(
  action: string,
  userId: string | null,
  maxRequests = 1,
): Promise<NextResponse | null> {
  const rl = await checkRateLimit(`admin-${action}:${userId}`, {
    maxRequests,
    windowSec: WINDOW_SEC,
    failClosed: true,
  });
  if (rl.allowed) return null;
  return NextResponse.json(
    { error: "Too many requests. Wait a minute and try again." },
    { status: 429 },
  );
}
