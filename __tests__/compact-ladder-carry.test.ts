/**
 * The carry boundary, on every compact formatter that survived the sweep.
 *
 * 999,950 is the value that broke every hand-rolled ladder: it is below
 * 1,000,000, so a raw-value ladder takes the K branch, and `.toFixed(1)`
 * then rounds 999.95 up to "1000.0K". 999,999,950 is the same trap one unit
 * higher, and it also proves the `B` tier exists. Both used to be wrong on
 * every formatter below.
 *
 * These assert the FIXED behaviour only. The sub-1K and negative cases are
 * here to pin what deliberately did NOT change: the sweep fixed the carry and
 * restyled nothing.
 *
 * The structural half — "no new private ladder appears" — lives in
 * `__tests__/no-private-compact-ladder.guard.test.ts`.
 */
import { describe, it, expect } from "vitest";
import { formatNumber } from "@/lib/format";
import { formatCompact } from "@/components/inspiration/format";
import { fmtViews } from "@/components/campaigns/wizard/create-wizard-core";
import { formatReferenceMetric } from "@/lib/planner/reference-video";
import { fmtCurrencyCompact } from "@/app/community/dashboard/charts/chart-kit";
import { formatViewsDisplay } from "@/lib/portfolio/live-examples";
import { formatCompact as formatDigestCompact } from "@/lib/community/digest-compact";
import { formatCompactNumber } from "@/components/accounts/AccountsContent";

describe("compact-number carry", () => {
  it("lib/format formatNumber carries into M and B", () => {
    expect(formatNumber(999_950)).toBe("1.0M");
    expect(formatNumber(999_999_950)).toBe("1.0B");
    expect(formatNumber(1_500_000_000)).toBe("1.5B");
    // unchanged
    expect(formatNumber(2_500_000)).toBe("2.5M");
    expect(formatNumber(12_300)).toBe("12.3K");
    expect(formatNumber(999)).toBe("999");
    expect(formatNumber(0)).toBe("0");
  });

  it("inspiration formatCompact carries, and still rounds sub-1K", () => {
    expect(formatCompact(999_950)).toBe("1.0M");
    expect(formatCompact(999_999_950)).toBe("1.0B");
    // unchanged: sub-1K is rounded to an integer string, not "999.6"
    expect(formatCompact(999.6)).toBe("1000");
    expect(formatCompact(4_200)).toBe("4.2K");
  });

  it("campaign-wizard fmtViews carries and still strips a trailing .0", () => {
    expect(fmtViews(999_950)).toBe("1M");
    expect(fmtViews(999_999_950)).toBe("1B");
    // unchanged
    expect(fmtViews(100_000)).toBe("100K");
    expect(fmtViews(1_500_000)).toBe("1.5M");
    expect(fmtViews(999)).toBe("999");
  });

  it("planner formatReferenceMetric carries and keeps its null contract", () => {
    expect(formatReferenceMetric(999_950)).toBe("1M");
    expect(formatReferenceMetric(999_999_950)).toBe("1B");
    // unchanged
    expect(formatReferenceMetric(1_200_000)).toBe("1.2M");
    expect(formatReferenceMetric(0)).toBeNull();
    expect(formatReferenceMetric(-5)).toBeNull();
    expect(formatReferenceMetric(null)).toBeNull();
  });

  it("chart-kit fmtCurrencyCompact carries and keeps the sign inside the $", () => {
    expect(fmtCurrencyCompact(999_950)).toBe("$1.0M");
    expect(fmtCurrencyCompact(999_999_950)).toBe("$1.0B");
    // unchanged: "$-12.3K" is what this axis has always rendered, and the
    // sub-1K path stays a whole-dollar round.
    expect(fmtCurrencyCompact(12_300)).toBe("$12.3K");
    expect(fmtCurrencyCompact(-12_300)).toBe("$-12.3K");
    expect(fmtCurrencyCompact(999.6)).toBe("$1000");
    expect(fmtCurrencyCompact(-42)).toBe("$-42");
    expect(fmtCurrencyCompact(0)).toBe("$0");
  });

  it("portfolio formatViewsDisplay carries and still strips a trailing .0", () => {
    expect(formatViewsDisplay(999_950)).toBe("1M");
    expect(formatViewsDisplay(999_999_950)).toBe("1B");
    // unchanged
    expect(formatViewsDisplay(1_200_000)).toBe("1.2M");
    expect(formatViewsDisplay(880_000)).toBe("880K");
    expect(formatViewsDisplay(950)).toBe("950");
    expect(formatViewsDisplay(0)).toBe("0");
  });

  it("discord digest formatCompact grows a B tier without moving K/M", () => {
    expect(formatDigestCompact(999_999_950)).toBe("1B");
    expect(formatDigestCompact(2_500_000_000)).toBe("2.5B");
    // unchanged: the 999_500 cutoff already carried K into M
    expect(formatDigestCompact(999_999)).toBe("1M");
    expect(formatDigestCompact(3_900)).toBe("3.9K");
    expect(formatDigestCompact(10_900_000)).toBe("10.9M");
    expect(formatDigestCompact(812)).toBe("812");
  });

  it("accounts formatCompactNumber drops the decimal at the carry boundary", () => {
    expect(formatCompactNumber(999_999_950)).toBe("1B");
    expect(formatCompactNumber(999_950)).toBe("1M");
    expect(formatCompactNumber(999.95)).toBe("1K");
    // unchanged: the conditional-decimal contract itself
    expect(formatCompactNumber(1_000_000)).toBe("1M");
    expect(formatCompactNumber(1_500_000)).toBe("1.5M");
    expect(formatCompactNumber(1_040_000)).toBe("1.0M");
    expect(formatCompactNumber(999)).toBe("999");
    expect(formatCompactNumber(0)).toBe("0");
  });
});
