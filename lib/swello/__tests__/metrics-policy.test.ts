import { describe, expect, it } from "vitest";
import { prepareSwelloMetrics } from "../metrics-policy";

const now = new Date("2026-09-08T08:00:00Z");
const measured = "2026-09-08T07:00:00Z";
const stats = { views: 0, likes: null, comments: 2 };
describe("Swello measurement acceptance", () => {
  it("preserves measured zero and unknown counters", () => {
    expect(prepareSwelloMetrics(stats, measured, now, null)).toEqual({ ...stats, measuredAt: new Date(measured) });
  });
  it("accepts partial measurements without inventing views", () => {
    expect(prepareSwelloMetrics({ views: null, likes: 4, comments: null }, measured, now, null)).toMatchObject({ views: null, likes: 4 });
  });
  it.each([null, "invalid", "2026-02-30T07:00:00Z", "2026-09-08T09:00:00Z"])("rejects missing, invalid or future measurement time: %s", time => {
    expect(prepareSwelloMetrics(stats, time, now, null)).toBeNull();
  });
  it.each(["2026-09-08T07:00:00Z", "2026-09-08T07:30:00Z"])("rejects repeated or older provider observations", watermark => {
    expect(prepareSwelloMetrics(stats, measured, now, new Date(watermark))).toBeNull();
  });
  it.each([-1, 1.5, 2147483648, NaN, Infinity, "3", undefined])("rejects invalid database counters: %s", views => {
    expect(prepareSwelloMetrics({ ...stats, views }, measured, now, null)).toBeNull();
  });
  it("ignores an envelope with no measurements", () => {
    expect(prepareSwelloMetrics({ views: null, likes: null, comments: null }, measured, now, null)).toBeNull();
  });
});
