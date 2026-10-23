/**
 * Review F10 (2026-10-20): the Auto Poster harness answered every
 * /api/finances read with one static payload, so its "previous month"
 * capture showed this month's totals over last month's grid and could not
 * prove D3 (never month A's figures under month B's label). The fixture now
 * answers each read for its own start/end window.
 */
import { describe, expect, it } from "vitest";
import { HARNESS_WORLDS } from "../e2e/visual/fixtures/auto-poster";
import { localMonthKey, localMonthRange, prevLocalMonthKey } from "@/lib/finances/earnings-calendar";

type Payload = {
  earnings: Array<{ postedAt: string; totalEarned: number }>;
  summary: { totalEarned: number };
  projection?: { totals: { projected: number } };
};

function read(month: string, proj = true): Payload {
  const f = HARNESS_WORLDS.earnings.finances as (url: string) => Payload;
  const { start, end } = localMonthRange(month);
  const q = new URLSearchParams({ start: start.toISOString(), end: end.toISOString() });
  if (proj) {
    q.set("projGranularity", "month");
    q.set("projStart", start.toISOString());
    q.set("projEnd", end.toISOString());
  }
  return f(`/api/finances?${q}`);
}

describe("Auto Poster harness finances fixture", () => {
  it("answers each month with that month's own rows and totals", () => {
    const now = read(localMonthKey());
    const prev = read(prevLocalMonthKey(localMonthKey()));
    const { start, end } = localMonthRange(prevLocalMonthKey(localMonthKey()));
    for (const r of prev.earnings) {
      const t = Date.parse(r.postedAt);
      expect(t >= start.getTime() && t <= end.getTime()).toBe(true);
    }
    expect(prev.earnings.length).toBeGreaterThan(0);
    expect(prev.summary.totalEarned).toBe(prev.earnings.reduce((s, r) => s + r.totalEarned, 0));
    expect(prev.summary.totalEarned).not.toBe(now.summary.totalEarned);
  });

  it("carries a projection only when asked, sized to the window", () => {
    expect(read(localMonthKey(), false).projection).toBeUndefined();
    const p = read(localMonthKey()).projection!.totals.projected;
    expect(p % 40).toBe(0);
    expect(p).toBeGreaterThanOrEqual(28 * 40);
  });
});
