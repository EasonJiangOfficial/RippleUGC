import { prisma } from "@/lib/prisma";
import { zonedWallTimeToUtc } from "@/lib/drive/schedule-time";

/**
 * Fallback zone when this creator has never told us one. UTC, deliberately:
 * it is the one zone that is the same wherever the process happens to run, so
 * the slot is at least REPRODUCIBLE. The server's own zone is not a fact about
 * the creator at all — see `defaultPlannerScheduledAt`.
 */
const PLANNER_FALLBACK_TIME_ZONE = "UTC";

/** The planner's default slot hour, in the creator's own morning. */
const PLANNER_DEFAULT_HOUR = 9;

/**
 * Default planner slot for a newly added row: 09:00 on the creator's own
 * calendar day, in the creator's own zone.
 *
 * ⚠️ IT USED TO BE the server-local `Date.setHours` setter — 09:00 IN THE SERVER'S ZONE.
 * `setHours` is local-zone, and the "local" in a Vercel function or a Railway
 * container is the platform's, not the creator's. A Manila creator whose
 * delivery was added while the server clock read 09:00 PDT got a row scheduled
 * for 00:00 the NEXT day, Manila time — midnight, not morning. The hour was
 * the server's offset all along.
 *
 * The zone is materialized with `zonedWallTimeToUtc` (lib/drive/schedule-time),
 * the same two-pass DST-correct converter the Drive auto-poster uses to put a
 * creator's "9:00 AM" at their 9am. One converter, both surfaces.
 */
export function defaultPlannerScheduledAt(now: Date, timeZone: string): Date {
  const zone = timeZone || PLANNER_FALLBACK_TIME_ZONE;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (t: string): number =>
    Number(parts.find((p) => p.type === t)?.value);
  return zonedWallTimeToUtc(
    { year: get("year"), month: get("month"), day: get("day") },
    PLANNER_DEFAULT_HOUR,
    0,
    zone,
  );
}

/**
 * The creator's IANA zone, or null when we have never been told one.
 *
 * ⚠️ THERE IS NO `User.timezone` COLUMN. The ONLY place this app has ever
 * asked a creator for their zone is the Drive auto-post folder setup
 * (`DriveWatchFolder.timezone`, captured from their browser — see
 * components/posts/DriveAutoPostSettings.tsx). So that row IS the creator's
 * stated zone, and reusing it beats inventing a second source of truth or
 * silently falling back to whatever zone the server boots in.
 *
 * ponytail: one indexed read on a rare click. A `User.timezone` column
 * captured at signup is the real upgrade, and it needs a migration this unit
 * does not own — when it lands, read it here first and keep this as the
 * fallback for rows that predate it.
 */
export async function creatorPlannerTimeZone(creatorUserId: string): Promise<string> {
  const folder = await prisma.driveWatchFolder.findFirst({
    where: { userId: creatorUserId, timezone: { not: null } },
    select: { timezone: true },
    orderBy: { updatedAt: "desc" },
  });
  return folder?.timezone || PLANNER_FALLBACK_TIME_ZONE;
}

