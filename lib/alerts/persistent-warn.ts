/**
 * Persistent-WARN escalation — the rule that separates a WARN nobody needs to
 * read from a WARN that means something is quietly dead.
 *
 * WHY THIS EXISTS
 * ---------------
 * Until now a WARN reached NOBODY. `lib/health/digest.ts` selects
 * `severity in (ERROR, CRITICAL)` only, so a WARN never emails; the admin tab
 * badge (`app/admin/page.tsx`) only turns red for `critical` or `error`, so a
 * WARN silently increments a number on a tab nobody opens. That has now cost us
 * two real incidents:
 *
 *   1. SCRAPE_PROVIDER_PAYMENT_REQUIRED — 422 occurrences while Instagram
 *      scraping was, in fact, dead (see the code's comment in registry.ts).
 *   2. YT_DLP_PIN_STALE — "yt-dlp pin 2026.07.04 is 48 days old" fired for
 *      18 days, correctly, and reached nobody. TikTok transcripts were broken.
 *
 * WHY WE DO NOT SIMPLY MAKE EVERY WARN LOUD
 * -----------------------------------------
 * Most WARNs are transient and self-correcting: INSPIRATION_ROTATION_SATURATED
 * drains on the next tick, SCRAPE_RATE_LIMITED clears with backoff. Paging on
 * those recreates the same failure in reverse — a channel that is always amber
 * is a channel nobody reads, which is exactly how the 422 got ignored.
 *
 * THE RULE
 * --------
 * An open WARN escalates when it is no longer plausibly transient:
 *
 *     open (resolvedAt IS NULL)
 *   AND still live (lastSeenAt within STALE_MS)
 *   AND ( age since firstSeenAt >= AGE_MS   OR   occurrenceCount >= COUNT )
 *
 * Age and recurrence are the two signals the existing columns can actually
 * support — no schema change. Either one alone is enough: a daily-cadence check
 * (the stale pin, ~1 occurrence/day) trips on AGE long before it could reach a
 * count threshold, and a hot loop (the 402, 422 occurrences in well under a day)
 * trips on COUNT long before it could reach the age threshold. Requiring BOTH
 * would have missed one of the two real incidents.
 *
 * FAILURE MODES, STATED PLAINLY
 * -----------------------------
 * False negatives (deliberate): the first 72 h of a slow-cadence silent failure
 * are quiet, and so are the first 49 occurrences of a fast one. A WARN that
 * fires once and never again is never escalated. This is the transient window
 * we are buying the quiet with; both real incidents cleared it inside a day.
 *
 * False positives (accepted): a steady-state trickle that is EXPECTED but never
 * auto-resolved (ENRICHMENT_ROW_UNENRICHABLE is the clearest case) will escalate
 * and then nag once a week until an operator resolves the row or the emitting
 * code starts calling `resolveAlert`. That is one line in one weekly email, and
 * it is arguably the correct prompt: an alert that is permanently open and never
 * actioned is either mis-severitied or should be resolving itself.
 *
 * STALE_MS is the bound on that nag: a row whose condition stopped firing more
 * than 30 days ago is dormant, not live, and drops out of escalation even while
 * it stays open. It cannot, however, let an auto-resolving alert hide a
 * still-broken condition — `recordAlert`'s ON CONFLICT clears `resolvedAt` and
 * refreshes `lastSeenAt` on every occurrence, so a condition that is still
 * breaking is always inside the window, and `firstSeenAt` is never reset by a
 * reopen. A resolve stops escalation only for as long as the condition is
 * genuinely gone.
 */

/** Open at least this long → not transient. Trips the 18-day stale pin on day 3. */
export const PERSISTENT_WARN_AGE_MS = 72 * 60 * 60 * 1000;

/** Fired at least this many times → not transient. Trips the 402 well before 422. */
export const PERSISTENT_WARN_COUNT = 50;

/** Not seen for this long → dormant, stop nagging (still open, just not live). */
export const PERSISTENT_WARN_STALE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Re-notify interval for an escalated WARN. Much longer than the ERROR digest's
 * 6 h: a persistent WARN is "quietly dead", not "on fire" — a weekly nudge until
 * a human acts is enough, and it is what keeps this channel readable.
 */
export const PERSISTENT_WARN_RENOTIFY_MS = 7 * 24 * 60 * 60 * 1000;

/** Max escalated WARN rows displayed in one email. */
export const PERSISTENT_WARN_DISPLAY_CAP = 25;

/** The subset of a SystemAlert row the rule reads. */
export interface PersistentWarnCandidate {
  severity: string;
  resolvedAt: Date | null;
  firstSeenAt: Date;
  lastSeenAt: Date;
  occurrenceCount: number;
}

/**
 * The rule, as a pure predicate. The Prisma `where` below MUST stay equivalent
 * to this — the tests drive both against the same fixtures.
 */
export function isPersistentWarn(
  alert: PersistentWarnCandidate,
  now: Date = new Date(),
): boolean {
  if (alert.severity !== "WARN") return false;
  if (alert.resolvedAt !== null) return false;
  const t = now.getTime();
  if (t - alert.lastSeenAt.getTime() > PERSISTENT_WARN_STALE_MS) return false;
  const oldEnough = t - alert.firstSeenAt.getTime() >= PERSISTENT_WARN_AGE_MS;
  return oldEnough || alert.occurrenceCount >= PERSISTENT_WARN_COUNT;
}

/**
 * The same rule as a Prisma `where` fragment, PLUS the re-notify gate (never
 * digested, or last digested more than PERSISTENT_WARN_RENOTIFY_MS ago) — the
 * identical mechanism `lib/health/digest.ts` already uses for ERRORs.
 */
export function persistentWarnWhere(now: Date = new Date()) {
  const t = now.getTime();
  return {
    severity: "WARN" as const,
    resolvedAt: null,
    lastSeenAt: { gt: new Date(t - PERSISTENT_WARN_STALE_MS) },
    AND: [
      {
        OR: [
          { firstSeenAt: { lte: new Date(t - PERSISTENT_WARN_AGE_MS) } },
          { occurrenceCount: { gte: PERSISTENT_WARN_COUNT } },
        ],
      },
      {
        OR: [
          { lastDigestedAt: null },
          {
            lastDigestedAt: {
              lte: new Date(t - PERSISTENT_WARN_RENOTIFY_MS),
            },
          },
        ],
      },
    ],
  };
}

/**
 * The rule WITHOUT the re-notify gate — for surfaces that show current state
 * rather than send a notification (the admin badge). An escalated WARN must
 * stay visible on the badge whether or not it was emailed recently.
 */
export function persistentWarnStateWhere(now: Date = new Date()) {
  const t = now.getTime();
  return {
    severity: "WARN" as const,
    resolvedAt: null,
    lastSeenAt: { gt: new Date(t - PERSISTENT_WARN_STALE_MS) },
    OR: [
      { firstSeenAt: { lte: new Date(t - PERSISTENT_WARN_AGE_MS) } },
      { occurrenceCount: { gte: PERSISTENT_WARN_COUNT } },
    ],
  };
}

/** Whole days a row has been open — used for the "open for N days" email copy. */
export function openDays(firstSeenAt: Date, now: Date = new Date()): number {
  const ms = now.getTime() - firstSeenAt.getTime();
  if (!Number.isFinite(ms) || ms < 0) return 0;
  return Math.floor(ms / (24 * 60 * 60 * 1000));
}
