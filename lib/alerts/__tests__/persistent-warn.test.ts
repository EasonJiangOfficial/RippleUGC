/**
 * The persistent-WARN escalation rule.
 *
 * Two of these cases are not hypothetical — they are the two production
 * incidents that motivated the rule, seeded from their real shapes so a
 * regression is caught by the actual history:
 *
 *   - YT_DLP_PIN_STALE: fired once a day for 18 days ("yt-dlp pin 2026.07.04
 *     is 48 days old"), correct every time, and reached nobody.
 *   - SCRAPE_PROVIDER_PAYMENT_REQUIRED: 422 occurrences while Instagram
 *     scraping was, in fact, dead.
 */
import { describe, it, expect } from "vitest";
import {
  isPersistentWarn,
  persistentWarnWhere,
  persistentWarnStateWhere,
  openDays,
  PERSISTENT_WARN_AGE_MS,
  PERSISTENT_WARN_COUNT,
  PERSISTENT_WARN_STALE_MS,
  PERSISTENT_WARN_RENOTIFY_MS,
} from "../persistent-warn";

const NOW = new Date("2026-08-21T12:00:00Z");
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function warn(overrides: Partial<Parameters<typeof isPersistentWarn>[0]> = {}) {
  return {
    severity: "WARN",
    resolvedAt: null,
    firstSeenAt: NOW,
    lastSeenAt: NOW,
    occurrenceCount: 1,
    ...overrides,
  };
}

describe("isPersistentWarn — the transient/persistent split", () => {
  it("a first-occurrence WARN does NOT escalate", () => {
    expect(isPersistentWarn(warn(), NOW)).toBe(false);
  });

  it("a WARN that has been re-firing for two days does NOT escalate yet", () => {
    expect(
      isPersistentWarn(
        warn({ firstSeenAt: new Date(NOW.getTime() - 2 * DAY), occurrenceCount: 2 }),
        NOW,
      ),
    ).toBe(false);
  });

  it("a WARN open beyond the age threshold escalates", () => {
    expect(
      isPersistentWarn(
        warn({
          firstSeenAt: new Date(NOW.getTime() - PERSISTENT_WARN_AGE_MS),
          occurrenceCount: 3,
        }),
        NOW,
      ),
    ).toBe(true);
  });

  it("a WARN whose count keeps climbing escalates even while young", () => {
    expect(
      isPersistentWarn(
        warn({
          firstSeenAt: new Date(NOW.getTime() - 2 * HOUR),
          occurrenceCount: PERSISTENT_WARN_COUNT,
        }),
        NOW,
      ),
    ).toBe(true);
    // One below the threshold is still transient.
    expect(
      isPersistentWarn(
        warn({
          firstSeenAt: new Date(NOW.getTime() - 2 * HOUR),
          occurrenceCount: PERSISTENT_WARN_COUNT - 1,
        }),
        NOW,
      ),
    ).toBe(false);
  });

  it("a RESOLVED alert stops escalating, however old or frequent", () => {
    expect(
      isPersistentWarn(
        warn({
          resolvedAt: new Date(NOW.getTime() - HOUR),
          firstSeenAt: new Date(NOW.getTime() - 40 * DAY),
          occurrenceCount: 5_000,
        }),
        NOW,
      ),
    ).toBe(false);
  });

  it("an auto-resolving alert cannot hide a STILL-broken condition", () => {
    // recordAlert's ON CONFLICT clears resolvedAt and refreshes lastSeenAt on
    // the next occurrence, and never resets firstSeenAt. So the moment the
    // condition fires again the row is open, live, and still old — escalated.
    const reopened = warn({
      resolvedAt: null,
      firstSeenAt: new Date(NOW.getTime() - 40 * DAY),
      lastSeenAt: NOW,
      occurrenceCount: 5_001,
    });
    expect(isPersistentWarn(reopened, NOW)).toBe(true);
  });

  it("a dormant row (not seen for longer than the stale window) drops out", () => {
    expect(
      isPersistentWarn(
        warn({
          firstSeenAt: new Date(NOW.getTime() - 90 * DAY),
          lastSeenAt: new Date(NOW.getTime() - PERSISTENT_WARN_STALE_MS - HOUR),
          occurrenceCount: 900,
        }),
        NOW,
      ),
    ).toBe(false);
  });

  it("ERROR and CRITICAL are untouched by this rule (they already notify)", () => {
    for (const severity of ["ERROR", "CRITICAL", "INFO"]) {
      expect(
        isPersistentWarn(
          warn({
            severity,
            firstSeenAt: new Date(NOW.getTime() - 30 * DAY),
            occurrenceCount: 1_000,
          }),
          NOW,
        ),
      ).toBe(false);
    }
  });
});

describe("the two real incidents", () => {
  it("YT_DLP_PIN_STALE — 18 days, ~1 occurrence/day — escalates (and would have on day 3)", () => {
    const firstSeenAt = new Date(NOW.getTime() - 18 * DAY);
    const eighteenDaysIn = warn({
      firstSeenAt,
      lastSeenAt: NOW,
      occurrenceCount: 18,
    });
    expect(isPersistentWarn(eighteenDaysIn, NOW)).toBe(true);

    // The count threshold alone would NEVER have caught this one: 18 < 50.
    // Age is what catches it, and it catches it on day 3, not day 18.
    const dayThree = new Date(firstSeenAt.getTime() + 3 * DAY);
    expect(
      isPersistentWarn(
        warn({ firstSeenAt, lastSeenAt: dayThree, occurrenceCount: 3 }),
        dayThree,
      ),
    ).toBe(true);

    // Day 2 is still inside the deliberate transient window.
    const dayTwo = new Date(firstSeenAt.getTime() + 2 * DAY);
    expect(
      isPersistentWarn(
        warn({ firstSeenAt, lastSeenAt: dayTwo, occurrenceCount: 2 }),
        dayTwo,
      ),
    ).toBe(false);
  });

  it("SCRAPE_PROVIDER_PAYMENT_REQUIRED — 422 occurrences in hours — escalates", () => {
    const firstSeenAt = new Date(NOW.getTime() - 6 * HOUR);
    expect(
      isPersistentWarn(
        warn({ firstSeenAt, lastSeenAt: NOW, occurrenceCount: 422 }),
        NOW,
      ),
    ).toBe(true);

    // The age threshold alone would NEVER have caught this one inside 6 hours.
    // Count is what catches it, at occurrence 50 rather than 422.
    const atFifty = new Date(firstSeenAt.getTime() + 40 * 60 * 1000);
    expect(
      isPersistentWarn(
        warn({ firstSeenAt, lastSeenAt: atFifty, occurrenceCount: 50 }),
        atFifty,
      ),
    ).toBe(true);
  });
});

describe("persistentWarnWhere — the DB query mirrors the predicate", () => {
  it("encodes severity, open-ness, liveness, and the two thresholds", () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = persistentWarnStateWhere(NOW) as any;
    expect(w.severity).toBe("WARN");
    expect(w.resolvedAt).toBeNull();
    expect(w.lastSeenAt.gt.getTime()).toBe(NOW.getTime() - PERSISTENT_WARN_STALE_MS);
    expect(w.OR[0].firstSeenAt.lte.getTime()).toBe(
      NOW.getTime() - PERSISTENT_WARN_AGE_MS,
    );
    expect(w.OR[1].occurrenceCount.gte).toBe(PERSISTENT_WARN_COUNT);
  });

  it("the notify variant adds the weekly re-notify gate", () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = persistentWarnWhere(NOW) as any;
    const [thresholds, renotify] = w.AND;
    expect(thresholds.OR[1].occurrenceCount.gte).toBe(PERSISTENT_WARN_COUNT);
    expect(renotify.OR[0].lastDigestedAt).toBeNull();
    expect(renotify.OR[1].lastDigestedAt.lte.getTime()).toBe(
      NOW.getTime() - PERSISTENT_WARN_RENOTIFY_MS,
    );
  });

  it("the state variant has NO re-notify gate (the badge must not blink off)", () => {
    expect("AND" in persistentWarnStateWhere(NOW)).toBe(false);
  });
});

describe("openDays", () => {
  it("floors to whole days and never goes negative", () => {
    expect(openDays(new Date(NOW.getTime() - 18 * DAY), NOW)).toBe(18);
    expect(openDays(new Date(NOW.getTime() - 3 * HOUR), NOW)).toBe(0);
    expect(openDays(new Date(NOW.getTime() + DAY), NOW)).toBe(0);
  });
});
