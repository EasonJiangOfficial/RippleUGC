/**
 * Tests for the daily auto-refresh-views scheduling decision.
 *
 * PRODUCTION OUTAGE this guards against: the cron ticks hourly and self-gates
 * on the admin UTC hour. The OLD gate ran ONLY on the exact target-hour tick
 * (`if (currentHour !== targetHour) return;`) and wrote a heartbeat nowhere
 * else — so a single lost tick at that hour (worker redeploy/restart at ~HH:00,
 * a Redis blip failing the cron lock closed, or the replica not scheduled at
 * HH:00) skipped the WHOLE day's refresh AND its heartbeat, going silently
 * stale for ~24h (node-cron never re-fires a missed tick). That is exactly the
 * observed "auto-refresh-views heartbeat is stale by 2155 min" alert.
 *
 * `shouldRunAutoRefresh` fixes it with same-day CATCH-UP while still running the
 * heavy all-user sync at most once per UTC day. These are REALISTIC NEGATIVE
 * tests: each asserts the exact decision + reason and FAILS if the gate regresses
 * to the old exact-hour-only behavior (or over-runs the expensive sync).
 */
import { describe, it, expect } from "vitest";
import {
  isAutoRefreshSettingsLoadFailure,
  nextAutoRefreshWindow,
  shouldRunAutoRefresh,
  type AutoRefreshDecision,
} from "@/lib/auto-refresh-schedule";

describe("nextAutoRefreshWindow — shared daily provider cadence", () => {
  it("uses today's UTC window before it opens and tomorrow's after it opens", () => {
    expect(nextAutoRefreshWindow(at("2026-07-03T05:59:59Z"), 6)).toEqual(
      at("2026-07-03T06:00:00Z"),
    );
    expect(nextAutoRefreshWindow(at("2026-07-03T06:00:00Z"), 6)).toEqual(
      at("2026-07-04T06:00:00Z"),
    );
    expect(nextAutoRefreshWindow(at("2026-07-03T23:30:00Z"), 6)).toEqual(
      at("2026-07-04T06:00:00Z"),
    );
    expect(nextAutoRefreshWindow(at("2026-12-31T23:30:00Z"), 4)).toEqual(
      at("2027-01-01T04:00:00Z"),
    );
  });

  it("rejects an invalid clock or configured hour instead of over-refreshing", () => {
    for (const hour of [Number.NaN, -1, 24, 6.5])
      expect(() => nextAutoRefreshWindow(at("2026-07-03T05:00:00Z"), hour)).toThrow();
    expect(() => nextAutoRefreshWindow(new Date(Number.NaN), 6)).toThrow();
  });
});

// Fixed UTC instants for deterministic assertions.
const at = (iso: string) => new Date(iso);

// Convenience: build the input with the production defaults (enabled, hour 6).
function input(overrides: {
  enabled?: boolean;
  targetHour?: number;
  now: Date;
  lastRunAt: Date | null;
}) {
  return {
    enabled: overrides.enabled ?? true,
    targetHour: overrides.targetHour ?? 6,
    now: overrides.now,
    lastRunAt: overrides.lastRunAt,
  };
}

describe("shouldRunAutoRefresh — normal daily run at the target hour", () => {
  it("RUNS 'due' at exactly the target UTC hour when it has not run today", () => {
    const d = shouldRunAutoRefresh(
      input({
        now: at("2026-07-03T06:00:05Z"),
        // Yesterday's run — a different UTC day, so today is still pending.
        lastRunAt: at("2026-07-02T06:34:41Z"),
      }),
    );
    expect(d).toEqual<AutoRefreshDecision>({ run: true, reason: "due" });
  });

  it("does NOT re-run later the same day once today's run completed", () => {
    // 07:00 tick after the 06:34 completion — the OLD code returned here too
    // (hour mismatch), and the new code must ALSO skip, but for the right
    // reason: the day is already done. This proves we never double-run the
    // heavy sync.
    const d = shouldRunAutoRefresh(
      input({
        now: at("2026-07-03T07:00:00Z"),
        lastRunAt: at("2026-07-03T06:34:41Z"),
      }),
    );
    expect(d).toEqual<AutoRefreshDecision>({
      run: false,
      reason: "already-ran-today",
    });
  });
});

describe("shouldRunAutoRefresh — CATCH-UP for a missed target-hour tick (the outage)", () => {
  it("RUNS 'catchup' at 07:00 when the 06:00 tick was lost (last run was yesterday)", () => {
    // This is the exact regression: without catch-up this returns skip and the
    // service stays stale for ~24h. It MUST run.
    const d = shouldRunAutoRefresh(
      input({
        now: at("2026-07-03T07:00:00Z"),
        lastRunAt: at("2026-07-02T06:34:41Z"),
      }),
    );
    expect(d).toEqual<AutoRefreshDecision>({ run: true, reason: "catchup" });
  });

  it("RUNS 'catchup' many hours later the same day (worker down 06:00→14:00)", () => {
    const d = shouldRunAutoRefresh(
      input({
        now: at("2026-07-03T14:00:00Z"),
        lastRunAt: at("2026-07-02T06:34:41Z"),
      }),
    );
    expect(d).toEqual<AutoRefreshDecision>({ run: true, reason: "catchup" });
  });

  it("RUNS 'catchup' when the service has NEVER written a heartbeat", () => {
    const d = shouldRunAutoRefresh(
      input({
        now: at("2026-07-03T09:00:00Z"),
        lastRunAt: null,
      }),
    );
    expect(d).toEqual<AutoRefreshDecision>({ run: true, reason: "catchup" });
  });

  it("stops catching up once the catch-up run itself has completed today", () => {
    // A catch-up ran at 07:15 and stamped a heartbeat; the 08:00 tick must skip.
    const d = shouldRunAutoRefresh(
      input({
        now: at("2026-07-03T08:00:00Z"),
        lastRunAt: at("2026-07-03T07:15:22Z"),
      }),
    );
    expect(d).toEqual<AutoRefreshDecision>({
      run: false,
      reason: "already-ran-today",
    });
  });

  it("treats a FAILED run today as done (error heartbeat is same-day) — no same-day retry storm", () => {
    // A run that threw still stamps lastRunAt=now with status error. We must NOT
    // hammer the rate-limited all-user sync every subsequent hour; it retries
    // tomorrow. lastRunAt here is earlier today.
    const d = shouldRunAutoRefresh(
      input({
        now: at("2026-07-03T10:00:00Z"),
        lastRunAt: at("2026-07-03T06:00:12Z"),
      }),
    );
    expect(d).toEqual<AutoRefreshDecision>({
      run: false,
      reason: "already-ran-today",
    });
  });
});

describe("shouldRunAutoRefresh — before the window / wrong hours", () => {
  it("does NOT run before the target hour, even if it never ran today", () => {
    // 02:00 with target 06:00 — must wait for the window to open, NOT catch up
    // into the small hours.
    const d = shouldRunAutoRefresh(
      input({
        now: at("2026-07-03T02:00:00Z"),
        lastRunAt: at("2026-07-02T06:34:41Z"),
      }),
    );
    expect(d).toEqual<AutoRefreshDecision>({
      run: false,
      reason: "before-window",
    });
  });

  it("does NOT run at midnight UTC with target 06 (before-window, not catch-up)", () => {
    const d = shouldRunAutoRefresh(
      input({
        now: at("2026-07-03T00:00:00Z"),
        lastRunAt: null,
      }),
    );
    expect(d).toEqual<AutoRefreshDecision>({
      run: false,
      reason: "before-window",
    });
  });

  it("honors a non-default target hour (e.g. 22:00 UTC)", () => {
    const dueAt22 = shouldRunAutoRefresh(
      input({
        targetHour: 22,
        now: at("2026-07-03T22:00:00Z"),
        lastRunAt: at("2026-07-02T22:10:00Z"),
      }),
    );
    expect(dueAt22).toEqual<AutoRefreshDecision>({ run: true, reason: "due" });

    // 21:00 is before the 22:00 window — must not run.
    const before = shouldRunAutoRefresh(
      input({
        targetHour: 22,
        now: at("2026-07-03T21:00:00Z"),
        lastRunAt: at("2026-07-02T22:10:00Z"),
      }),
    );
    expect(before).toEqual<AutoRefreshDecision>({
      run: false,
      reason: "before-window",
    });
  });
});

describe("shouldRunAutoRefresh — disabled + corrupt settings never run", () => {
  it("does NOT run when the master toggle is OFF (even at the target hour)", () => {
    const d = shouldRunAutoRefresh(
      input({
        enabled: false,
        now: at("2026-07-03T06:00:00Z"),
        lastRunAt: at("2026-07-02T06:34:41Z"),
      }),
    );
    expect(d).toEqual<AutoRefreshDecision>({ run: false, reason: "disabled" });
  });

  it("does NOT run every hour when targetHour is corrupt (NaN / out of range)", () => {
    // A corrupt setting must NOT flip into "run every hour" — that would hammer
    // every user's provider quota. Guard against NaN and out-of-range hours.
    for (const bad of [Number.NaN, -1, 24, 6.5]) {
      const d = shouldRunAutoRefresh(
        input({
          targetHour: bad,
          now: at("2026-07-03T09:00:00Z"),
          lastRunAt: null,
        }),
      );
      expect(d).toEqual<AutoRefreshDecision>({
        run: false,
        reason: "invalid-hour",
      });
    }
  });
});

describe("isAutoRefreshSettingsLoadFailure — settings never loaded", () => {
  it("matches the production Auto View Refresh Prisma banner", () => {
    expect(
      isAutoRefreshSettingsLoadFailure(
        "\nInvalid `prisma.siteSettings.findUnique()` invocation in\n" +
          "/app/lib/site-settings.ts:128:41\n",
      ),
    ).toBe(true);
  });

  it("matches the prefixed heartbeat written after this fix", () => {
    expect(
      isAutoRefreshSettingsLoadFailure(
        "settings-load-failed: FATAL: (ECHECKOUTTIMEOUT)",
      ),
    ).toBe(true);
  });

  it("does NOT match a mid-sync failure (same-day retry would hit rate limits)", () => {
    expect(
      isAutoRefreshSettingsLoadFailure(
        "failed after 12 users, 40 synced: provider down",
      ),
    ).toBe(false);
    expect(isAutoRefreshSettingsLoadFailure(undefined)).toBe(false);
  });
});
