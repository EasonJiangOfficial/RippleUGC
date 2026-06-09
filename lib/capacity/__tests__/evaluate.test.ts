/**
 * Boundary matrix + runway tests for the capacity threshold engine.
 *
 * These are the critical edge cases: thresholds are `>=` (exactly 80/90% trip),
 * unknown is NEVER ok, over-quota flags, no divide-by-zero on an unconfigured
 * limit, and the runway slope maths.
 */
import { describe, it, expect } from "vitest";
import {
  evaluate,
  projectRunway,
  summarise,
  hasActionableFindings,
  type CollectedMetric,
} from "../evaluate";
import type { ProviderLimit } from "../limits";

function limit(overrides: Partial<ProviderLimit> = {}): ProviderLimit {
  return {
    id: "test",
    label: "Test provider",
    unit: "count",
    period: "month",
    limit: 1000,
    warnPct: 0.8,
    critPct: 0.9,
    hasUsageApi: true,
    ...overrides,
  };
}

function metric(
  used: number | null,
  overrides: Partial<CollectedMetric> = {},
): CollectedMetric {
  return { id: "test", used, estimated: false, ...overrides };
}

function levelFor(used: number | null, lim = limit()): string {
  const [f] = evaluate([metric(used)], [lim]);
  return f.level;
}

describe("evaluate — boundary matrix", () => {
  it("79.9% → ok", () => {
    expect(levelFor(799)).toBe("ok");
  });

  it("exactly 80.0% → warn (>= boundary)", () => {
    expect(levelFor(800)).toBe("warn");
  });

  it("89.9% → warn", () => {
    expect(levelFor(899)).toBe("warn");
  });

  it("exactly 90.0% → crit (>= boundary)", () => {
    expect(levelFor(900)).toBe("crit");
  });

  it("used === limit (100%) → crit", () => {
    expect(levelFor(1000)).toBe("crit");
  });

  it("over quota (>100%) → crit + over flag", () => {
    const [f] = evaluate([metric(1120)], [limit()]);
    expect(f.level).toBe("crit");
    expect(f.over).toBe(true);
    expect(f.pct).toBeCloseTo(1.12, 5);
  });

  it("used === null → unknown (NOT ok)", () => {
    expect(levelFor(null)).toBe("unknown");
  });

  it("a missing collected metric → unknown (NOT ok)", () => {
    const [f] = evaluate([], [limit()]);
    expect(f.level).toBe("unknown");
    expect(f.used).toBeNull();
  });

  it("negative used (corrupt) → unknown, never ok", () => {
    expect(levelFor(-5)).toBe("unknown");
  });

  it("limit = 0 → unconfigured, no divide-by-zero, pct null", () => {
    const [f] = evaluate([metric(500)], [limit({ limit: 0 })]);
    expect(f.level).toBe("unconfigured");
    expect(f.pct).toBeNull();
    expect(Number.isNaN(f.pct as unknown as number)).toBe(false);
  });

  it("respects per-provider custom thresholds", () => {
    const lim = limit({ warnPct: 0.5, critPct: 0.7 });
    expect(levelFor(500, lim)).toBe("warn"); // exactly 50%
    expect(levelFor(700, lim)).toBe("crit"); // exactly 70%
    expect(levelFor(499, lim)).toBe("ok");
  });
});

describe("evaluate — estimated flag", () => {
  it("estimated metric carries through to the finding", () => {
    const [f] = evaluate(
      [metric(850, { estimated: true })],
      [limit({ hasUsageApi: false })],
    );
    expect(f.estimated).toBe(true);
  });

  it("a missing metric for a no-usage-API limit is still flagged estimated", () => {
    const [f] = evaluate([], [limit({ hasUsageApi: false })]);
    expect(f.estimated).toBe(true);
    expect(f.level).toBe("unknown");
  });
});

describe("summarise + hasActionableFindings", () => {
  it("counts each level and detects actionable findings", () => {
    const findings = evaluate(
      [
        metric(950, { id: "a" }), // crit
        metric(850, { id: "b" }), // warn
        metric(null, { id: "c" }), // unknown
        metric(100, { id: "d" }), // ok
      ],
      [
        limit({ id: "a" }),
        limit({ id: "b" }),
        limit({ id: "c" }),
        limit({ id: "d" }),
        limit({ id: "e", limit: 0 }), // unconfigured (no metric)
      ],
    );
    const s = summarise(findings);
    expect(s).toEqual({
      crit: 1,
      warn: 1,
      unknown: 1,
      ok: 1,
      unconfigured: 1,
    });
    expect(hasActionableFindings(findings)).toBe(true);
  });

  it("all-ok findings are NOT actionable", () => {
    const findings = evaluate([metric(10)], [limit()]);
    expect(hasActionableFindings(findings)).toBe(false);
  });
});

describe("projectRunway — slope from history", () => {
  const absLimit = limit({ period: "absolute", limit: 100 });

  it("positive slope → finite runway days", () => {
    // +10/day, at 50 → 50 remaining / 10 = 5 days.
    const history = [
      { day: "2026-06-01", used: 10 },
      { day: "2026-06-02", used: 20 },
      { day: "2026-06-03", used: 30 },
      { day: "2026-06-04", used: 40 },
      { day: "2026-06-05", used: 50 },
    ];
    const days = projectRunway(absLimit, 50, history, new Date("2026-06-05T07:00:00Z"));
    expect(days).toBe(5);
  });

  it("flat slope → null (not approaching the limit)", () => {
    const history = [
      { day: "2026-06-01", used: 50 },
      { day: "2026-06-02", used: 50 },
      { day: "2026-06-03", used: 50 },
    ];
    expect(projectRunway(absLimit, 50, history)).toBeNull();
  });

  it("negative slope (shrinking) → null", () => {
    const history = [
      { day: "2026-06-01", used: 80 },
      { day: "2026-06-02", used: 70 },
      { day: "2026-06-03", used: 60 },
    ];
    expect(projectRunway(absLimit, 60, history)).toBeNull();
  });

  it("already over the limit → 0 days runway", () => {
    expect(projectRunway(absLimit, 120, undefined)).toBe(0);
  });

  it("absolute metric with < 2 snapshots → null (no growth rate yet)", () => {
    expect(
      projectRunway(absLimit, 50, [{ day: "2026-06-05", used: 50 }]),
    ).toBeNull();
    expect(projectRunway(absLimit, 50, undefined)).toBeNull();
  });

  it("handles irregular capture gaps via day-index x-axis", () => {
    // jumps from day 1 to day 5: +40 over 4 days = 10/day. remaining 50 → 5 days.
    const history = [
      { day: "2026-06-01", used: 10 },
      { day: "2026-06-05", used: 50 },
    ];
    expect(projectRunway(absLimit, 50, history)).toBe(5);
  });
});

describe("projectRunway — month-to-date fallback", () => {
  it("month counter with no history extrapolates from day-of-month", () => {
    // monthly limit 1000, used 300 on the 10th → 30/day → 700 remaining / 30 ≈ 23 days.
    const monthLimit = limit({ period: "month", limit: 1000 });
    const now = new Date("2026-06-10T07:00:00Z");
    expect(projectRunway(monthLimit, 300, undefined, now)).toBe(23);
  });

  it("daily counter → null (resets each day, no multi-day runway)", () => {
    const dayLimit = limit({ period: "day", limit: 500 });
    expect(projectRunway(dayLimit, 250, undefined, new Date("2026-06-10T07:00:00Z"))).toBeNull();
  });

  it("zero usage month-to-date → null (no rate)", () => {
    const monthLimit = limit({ period: "month", limit: 1000 });
    expect(projectRunway(monthLimit, 0, undefined, new Date("2026-06-10T07:00:00Z"))).toBeNull();
  });
});
