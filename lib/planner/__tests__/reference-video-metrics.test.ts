import { describe, expect, it } from "vitest";
import { formatReferenceMetric } from "@/lib/planner/reference-video";

describe("formatReferenceMetric", () => {
  it("hides absent / zero / negative / non-finite values (returns null → no badge)", () => {
    expect(formatReferenceMetric(null)).toBeNull();
    expect(formatReferenceMetric(undefined)).toBeNull();
    expect(formatReferenceMetric(0)).toBeNull();
    expect(formatReferenceMetric(-5)).toBeNull();
    expect(formatReferenceMetric(Number.NaN)).toBeNull();
    expect(formatReferenceMetric(Number.POSITIVE_INFINITY)).toBeNull();
  });

  it("shows small counts verbatim", () => {
    expect(formatReferenceMetric(1)).toBe("1");
    expect(formatReferenceMetric(42)).toBe("42");
    expect(formatReferenceMetric(999)).toBe("999");
  });

  it("formats thousands with K, trimming a trailing .0", () => {
    expect(formatReferenceMetric(1000)).toBe("1K");
    expect(formatReferenceMetric(1500)).toBe("1.5K");
    expect(formatReferenceMetric(12_300)).toBe("12.3K");
  });

  it("formats millions with M", () => {
    expect(formatReferenceMetric(1_000_000)).toBe("1M");
    expect(formatReferenceMetric(1_200_000)).toBe("1.2M");
    expect(formatReferenceMetric(15_000_000)).toBe("15M");
  });

  it("formats billions with B", () => {
    expect(formatReferenceMetric(1_000_000_000)).toBe("1B");
    expect(formatReferenceMetric(2_500_000_000)).toBe("2.5B");
  });

  it("rounds to one decimal before bucketing", () => {
    expect(formatReferenceMetric(1499)).toBe("1.5K"); // 1.499 → 1.5
    expect(formatReferenceMetric(1_990_000)).toBe("2M"); // 1.99 → 2.0 → trimmed
  });
});
