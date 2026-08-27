/**
 * lib/editor/__tests__/earnings-calendar.test.ts
 *
 * The editor calendar is a MAPPING onto the creator calendar builder, so what
 * is worth testing is the mapping and nothing the shared builder already owns:
 *   · cents in, dollars out, and the month total is the sum of the day cells
 *   · a job with no UGC Deal still counts in its day but invents no deal
 *   · nothing invents a bonus, because an editor has no bonus lane
 *   · a $0 accrual reads as $0, NOT as the "no reading" dash
 */
import { describe, it, expect } from "vitest";
import { buildEditorEarningsCalendar } from "@/lib/editor/earnings-calendar";

const NOW = new Date("2026-08-24T12:00:00");

function job(
  recordedAt: string,
  amountCents: number,
  dealId: string | null = null,
  dealName: string | null = null,
) {
  return { recordedAt, amountCents, dealId, dealName };
}

function dayOf(model: ReturnType<typeof buildEditorEarningsCalendar>, date: string) {
  return model.days.find((d) => d.date === date);
}

describe("buildEditorEarningsCalendar", () => {
  it("buckets accruals by day and reports cents as dollars", () => {
    const model = buildEditorEarningsCalendar({
      month: "2026-08",
      now: NOW,
      jobs: [
        job("2026-08-03T09:00:00", 350, "deal-1", "Glow Serum"),
        job("2026-08-03T18:00:00", 350, "deal-1", "Glow Serum"),
        job("2026-08-12T10:00:00", 350, "deal-2", "Night Cream"),
      ],
    });

    expect(dayOf(model, "2026-08-03")?.earnings).toBe(7);
    expect(dayOf(model, "2026-08-03")?.videoCount).toBe(2);
    expect(dayOf(model, "2026-08-03")?.isPaid).toBe(true);
    expect(dayOf(model, "2026-08-12")?.earnings).toBe(3.5);
    expect(dayOf(model, "2026-08-04")?.earnings).toBe(0);
  });

  it("the month total and the average come from the SAME cents as the cells", () => {
    const model = buildEditorEarningsCalendar({
      month: "2026-08",
      now: NOW,
      jobs: [
        job("2026-08-03T09:00:00", 350, "deal-1", "Glow Serum"),
        job("2026-08-10T09:00:00", 350, "deal-1", "Glow Serum"),
        job("2026-08-18T09:00:00", 350, "deal-1", "Glow Serum"),
      ],
    });

    expect(model.sidebar.thisMonth).toBe(10.5);
    expect(model.sidebar.avgPerVideo).toBe(3.5);
    const cells = model.days.reduce((s, d) => s + (d.earnings ?? 0), 0);
    expect(cells).toBeCloseTo(model.sidebar.thisMonth!, 10);
  });

  it("with no jobs the average is a dash, not a claim of zero", () => {
    const model = buildEditorEarningsCalendar({
      month: "2026-08",
      now: NOW,
      jobs: [],
    });
    expect(model.sidebar.avgPerVideo).toBeNull();
    expect(model.sidebar.thisMonth).toBe(0);
    expect(model.byDeal).toEqual([]);
  });

  it("a job with no UGC Deal counts in its day but adds no deal line", () => {
    const model = buildEditorEarningsCalendar({
      month: "2026-08",
      now: NOW,
      jobs: [
        job("2026-08-05T09:00:00", 350),
        job("2026-08-05T09:00:00", 350, "deal-1", "Glow Serum"),
      ],
    });
    expect(dayOf(model, "2026-08-05")?.earnings).toBe(7);
    expect(model.byDeal).toEqual([
      { id: "deal-1", name: "Glow Serum", earnings: 3.5 },
    ]);
  });

  it("⛔ adds no bonus: the deal line total never lands in a day cell", () => {
    const model = buildEditorEarningsCalendar({
      month: "2026-08",
      now: NOW,
      jobs: [job("2026-08-07T09:00:00", 350, "deal-1", "Glow Serum")],
    });
    // 3.50 in the cell and 3.50 on the bar. A bonus pass would make one 7.00.
    expect(dayOf(model, "2026-08-07")?.earnings).toBe(3.5);
    expect(model.byDeal[0]?.earnings).toBe(3.5);
    expect(model.sidebar.thisMonth).toBe(3.5);
  });

  it("a $0 accrual reads as $0, never as the no-reading dash", () => {
    // An accrual is a recorded debt: if it says nothing, it IS nothing. The
    // dash means "we could not measure this", which never applies here.
    const model = buildEditorEarningsCalendar({
      month: "2026-08",
      now: NOW,
      jobs: [job("2026-08-09T09:00:00", 0, "deal-1", "Glow Serum")],
    });
    expect(dayOf(model, "2026-08-09")?.earnings).toBe(0);
    expect(dayOf(model, "2026-08-09")?.videoCount).toBe(1);
  });

  it("ignores accruals outside the displayed month", () => {
    const model = buildEditorEarningsCalendar({
      month: "2026-08",
      now: NOW,
      jobs: [
        job("2026-07-31T09:00:00", 350, "deal-1", "Glow Serum"),
        job("2026-08-02T09:00:00", 350, "deal-1", "Glow Serum"),
      ],
    });
    expect(model.sidebar.thisMonth).toBe(3.5);
    expect(model.byDeal[0]?.earnings).toBe(3.5);
  });
});
