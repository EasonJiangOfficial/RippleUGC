/**
 * Tests for lib/alerts/auto-resolve.ts — the staleness auto-resolve sweep.
 *
 * The dangerous failure mode here is the OPPOSITE of the usual one: closing a
 * row whose problem is still live silently hides a real incident. So the
 * assertions are weighted toward what the sweep must REFUSE to touch —
 * anything without an explicit rule, anything CRITICAL, and anything that has
 * fired recently — with the reopen round trip proving that even a wrong
 * auto-resolve self-corrects on the next occurrence.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    systemAlert: {
      updateMany: vi.fn(),
    },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import {
  runStaleAlertAutoResolve,
  AUTO_RESOLVE_RULES,
  AUTO_RESOLVE_RESOLVED_BY,
} from "../auto-resolve";
import { ALERT_CODES, ALERT_SOURCES } from "../registry";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-07-26T00:00:00.000Z");

interface UpdateManyArg {
  where: {
    source?: string;
    code: string;
    resolvedAt: null;
    lastSeenAt: { lt: Date };
    severity: { notIn: string[] };
  };
  data: { resolvedAt: Date; resolvedBy: string };
}

function calls(): UpdateManyArg[] {
  return prismaMock.systemAlert.updateMany.mock.calls.map(
    (c) => c[0] as UpdateManyArg,
  );
}

describe("runStaleAlertAutoResolve", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    prismaMock.systemAlert.updateMany.mockResolvedValue({ count: 0 });
  });

  it("only ever targets rows that are still open", async () => {
    await runStaleAlertAutoResolve(NOW);
    expect(calls().length).toBe(AUTO_RESOLVE_RULES.length);
    for (const c of calls()) {
      expect(c.where.resolvedAt).toBeNull();
    }
  });

  it("never auto-resolves a CRITICAL row, whatever the rules say", async () => {
    await runStaleAlertAutoResolve(NOW);
    for (const c of calls()) {
      expect(c.where.severity.notIn).toContain("CRITICAL");
    }
  });

  it("requires the row to have been quiet for the rule's full quiet period", async () => {
    await runStaleAlertAutoResolve(NOW);
    for (const rule of AUTO_RESOLVE_RULES) {
      const c = calls().find(
        (x) =>
          x.where.code === rule.code &&
          (rule.source === "*"
            ? x.where.source === undefined
            : x.where.source === rule.source),
      );
      expect(c, `no sweep issued for ${rule.source}:${rule.code}`).toBeDefined();
      expect((c as UpdateManyArg).where.lastSeenAt.lt).toEqual(
        new Date(NOW.getTime() - rule.quietMs),
      );
    }
  });

  it("stamps resolvedBy so an auto-close is distinguishable from a human one", async () => {
    await runStaleAlertAutoResolve(NOW);
    for (const c of calls()) {
      expect(c.data.resolvedBy).toBe(AUTO_RESOLVE_RESOLVED_BY);
      expect(c.data.resolvedAt).toEqual(NOW);
    }
  });

  it("sums the per-rule counts and reports a breakdown", async () => {
    prismaMock.systemAlert.updateMany
      .mockResolvedValueOnce({ count: 2 })
      .mockResolvedValue({ count: 0 });
    const res = await runStaleAlertAutoResolve(NOW);
    expect(res.resolved).toBe(2);
    expect(res.byRule).toHaveLength(1);
    expect(res.byRule[0].resolved).toBe(2);
  });

  it("never throws when a sweep query fails", async () => {
    prismaMock.systemAlert.updateMany.mockRejectedValue(new Error("db down"));
    await expect(runStaleAlertAutoResolve(NOW)).resolves.toEqual({
      resolved: 0,
      byRule: [],
    });
  });

  it("closes the 11-day-quiet CLIENT_CHUNK_LOAD_ERROR but not a 2-day-quiet render crash", async () => {
    // Both classes are opted in at 10 days; the difference is purely quietness,
    // which is exactly the property the sweep is allowed to act on.
    const chunkRule = AUTO_RESOLVE_RULES.find(
      (r) => r.code === ALERT_CODES.CLIENT_CHUNK_LOAD_ERROR,
    );
    const renderRule = AUTO_RESOLVE_RULES.find(
      (r) => r.code === ALERT_CODES.CLIENT_RENDER_CRASH,
    );
    expect(chunkRule).toBeDefined();
    expect(renderRule).toBeDefined();

    const chunkLastSeen = new Date(NOW.getTime() - 11.4 * DAY);
    const renderLastSeen = new Date(NOW.getTime() - 2.3 * DAY);

    await runStaleAlertAutoResolve(NOW);

    const chunkCutoff = calls().find(
      (c) => c.where.code === ALERT_CODES.CLIENT_CHUNK_LOAD_ERROR,
    )?.where.lastSeenAt.lt as Date;
    const renderCutoff = calls().find(
      (c) => c.where.code === ALERT_CODES.CLIENT_RENDER_CRASH,
    )?.where.lastSeenAt.lt as Date;

    expect(chunkLastSeen.getTime()).toBeLessThan(chunkCutoff.getTime());
    expect(renderLastSeen.getTime()).toBeGreaterThan(renderCutoff.getTime());
  });

  it("leaves the still-broken worker/match-videos WORKER_JOB_FAILED alone", async () => {
    // Quiet for 8 days only because that code path has not run. There is no
    // rule for it, and there must not be one — the prisma invocation bug it
    // reports is still in the code.
    expect(
      AUTO_RESOLVE_RULES.some(
        (r) => r.code === ALERT_CODES.WORKER_JOB_FAILED,
      ),
    ).toBe(false);

    await runStaleAlertAutoResolve(NOW);
    expect(
      calls().some((c) => c.where.code === ALERT_CODES.WORKER_JOB_FAILED),
    ).toBe(false);
  });

  it("relies on recordAlert's ON CONFLICT to reopen anything it closed", () => {
    // The safety net for a wrong auto-resolve is that the very next occurrence
    // reopens the row. That clause lives in lib/alerts/record.ts and is asserted
    // directly by lib/alerts/__tests__/record.test.ts ("ON CONFLICT clause
    // clears resolvedAt and increments reopenCount via CASE"). This test pins
    // the dependency so the reopen path can't be dropped while this sweep keeps
    // closing rows.
    const recordSrc = readFileSync(
      join(process.cwd(), "lib/alerts/record.ts"),
      "utf8",
    );
    expect(recordSrc).toContain('WHEN "SystemAlert"."resolvedAt" IS NOT NULL THEN NULL');
    expect(recordSrc).toContain('"reopenCount" = CASE');
  });

  it("only opts in classes whose condition is continuously re-tested", async () => {
    // The rule table is the entire safety argument, so it is asserted
    // explicitly rather than left to review. Adding a rule is a deliberate act
    // that has to update this list.
    const keys = AUTO_RESOLVE_RULES.map((r) => `${r.source}:${r.code}`).sort();
    expect(keys).toEqual(
      [
        `${ALERT_SOURCES.CLIENT_RENDER}:${ALERT_CODES.CLIENT_RENDER_CRASH}`,
        `${ALERT_SOURCES.CLIENT_RUNTIME}:${ALERT_CODES.CLIENT_CHUNK_LOAD_ERROR}`,
        `${ALERT_SOURCES.CLIENT_RUNTIME}:${ALERT_CODES.CLIENT_UNHANDLED_ERROR}`,
        `${ALERT_SOURCES.CLIENT_RUNTIME}:${ALERT_CODES.CLIENT_UNHANDLED_REJECTION}`,
        `*:${ALERT_CODES.WORKER_STALLED}`,
      ].sort(),
    );
    // Every rule must carry a written justification.
    for (const r of AUTO_RESOLVE_RULES) {
      expect(r.reason.length).toBeGreaterThan(20);
      expect(r.quietMs).toBeGreaterThanOrEqual(10 * DAY);
    }
  });
});
