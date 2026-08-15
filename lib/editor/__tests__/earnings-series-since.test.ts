/**
 * getEditorEarningsSeriesSince — the ONE aggregation behind BOTH the
 * "Earned (period)" tile and the earnings chart.
 *
 * The property that matters is not "the total is right", it is "the total is
 * the chart's total". A separate SQL SUM alongside a separate bucketing query
 * can disagree in ways nothing surfaces — so `totalCents` is derived from the
 * points, and these tests pin that it stays derived.
 */
import { describe, it, expect, vi } from "vitest";
import { getEditorEarningsSeriesSince } from "@/lib/editor/earnings";
import { dayKeysInWindow } from "@/lib/workspace/date-keys";

type Client = Parameters<typeof getEditorEarningsSeriesSince>[2];

function clientWith(rows: { amountCents: number; recordedAt: Date }[]): {
  client: Client;
  findMany: ReturnType<typeof vi.fn>;
} {
  const findMany = vi.fn(async () => rows);
  return {
    client: { editorEarning: { findMany } } as unknown as Client,
    findMany,
  };
}

/** `n` days back from now, at midday UTC so it cannot straddle a day boundary. */
function daysAgo(n: number): Date {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  d.setUTCHours(12, 0, 0, 0);
  return d;
}

describe("getEditorEarningsSeriesSince", () => {
  it("scopes to the editor and the window, and asks only for what it buckets", () => {
    const since = new Date("2026-07-15T00:00:00.000Z");
    const { client, findMany } = clientWith([]);
    return getEditorEarningsSeriesSince("editor-1", since, client).then(() => {
      expect(findMany).toHaveBeenCalledWith({
        where: {
          editorUserId: "editor-1",
          recordedAt: { gte: since },
          // ⚠️ FORFEITED EXCLUDED (2026-08-15) — see getEditorEarningsSummary.
          // The tile is DERIVED from these points, so filtering here filters
          // both and the chart cannot disagree with the number above it.
          status: { not: "FORFEITED" },
        },
        select: { amountCents: true, recordedAt: true },
      });
    });
  });

  it("buckets rows by UTC day and zero-seeds the rest of the window", async () => {
    const since = daysAgo(6);
    const { client } = clientWith([
      { amountCents: 350, recordedAt: daysAgo(5) },
      { amountCents: 350, recordedAt: daysAgo(5) },
      { amountCents: 700, recordedAt: daysAgo(1) },
    ]);

    const { points, totalCents } = await getEditorEarningsSeriesSince(
      "editor-1",
      since,
      client,
    );

    // One point per day key — a continuous x-axis, not just the days with money.
    expect(points.map((p) => p.date)).toEqual(dayKeysInWindow(since));
    expect(points.filter((p) => p.cents > 0).map((p) => p.cents)).toEqual([700, 700]);
    expect(totalCents).toBe(1400);
  });

  it("totalCents IS the sum of the rendered points, always", async () => {
    const since = daysAgo(10);
    const { client } = clientWith([
      { amountCents: 350, recordedAt: daysAgo(9) },
      { amountCents: 1250, recordedAt: daysAgo(4) },
      { amountCents: 1550, recordedAt: daysAgo(0) },
    ]);

    const { points, totalCents } = await getEditorEarningsSeriesSince(
      "editor-1",
      since,
      client,
    );
    expect(totalCents).toBe(points.reduce((n, p) => n + p.cents, 0));
    expect(totalCents).toBe(3150);
  });

  it("CLAMPS an out-of-span stamp into the window instead of dropping it", async () => {
    // A future-dated / clock-skewed `recordedAt` still satisfies `gte: since`,
    // so it is money the tile would report. If bucketing dropped it, the tile
    // would read more than the bars add up to and nothing would look wrong.
    const since = daysAgo(3);
    const future = new Date();
    future.setUTCDate(future.getUTCDate() + 30);
    const { client } = clientWith([
      { amountCents: 500, recordedAt: daysAgo(1) },
      { amountCents: 999, recordedAt: future },
    ]);

    const { points, totalCents } = await getEditorEarningsSeriesSince(
      "editor-1",
      since,
      client,
    );
    expect(totalCents).toBe(1499);
    expect(points.reduce((n, p) => n + p.cents, 0)).toBe(1499);
    // Clamped to the last day of the window, not invented as a new bucket.
    expect(points.map((p) => p.date)).toEqual(dayKeysInWindow(since));
    expect(points[points.length - 1].cents).toBe(999);
  });

  it("returns a zero-seeded series, not an empty one, when the editor earned nothing", async () => {
    const since = daysAgo(4);
    const { client } = clientWith([]);
    const { points, totalCents } = await getEditorEarningsSeriesSince(
      "editor-1",
      since,
      client,
    );
    expect(totalCents).toBe(0);
    expect(points.length).toBeGreaterThan(0);
    expect(points.every((p) => p.cents === 0)).toBe(true);
  });

  it("keeps money in whole cents — never a float", async () => {
    const since = daysAgo(2);
    const { client } = clientWith([{ amountCents: 333, recordedAt: daysAgo(1) }]);
    const { points, totalCents } = await getEditorEarningsSeriesSince(
      "editor-1",
      since,
      client,
    );
    expect(Number.isInteger(totalCents)).toBe(true);
    expect(points.every((p) => Number.isInteger(p.cents))).toBe(true);
  });
});
