/**
 * The read-side half of the fabricated-zero guard.
 *
 * The metric write guards (`buildPfmMetricsUpdate` in
 * lib/providers/post-for-me.ts) guarantee `PlatformPost.viewCount` is only
 * ever written from a POSITIVE provider reading, so a stored 0 always means
 * "no reading has ever landed" and never "measured, and it was zero". These
 * are money-path assertions: 269 live campaigns price on views, and 2591
 * production rows sat in exactly that state on 2026-08-24, so a per-post
 * surface that prints "0" tells a brand a creator earned nothing on a video
 * nobody ever measured.
 */
import { describe, it, expect } from "vitest";
import { formatViewCount, NO_VIEW_READING } from "@/lib/format-views";

describe("formatViewCount", () => {
  it("NEVER renders a missing reading as the digit zero", () => {
    const rendered = formatViewCount(0);
    expect(rendered).not.toBe("0");
    expect(rendered).not.toMatch(/\d/);
    expect(rendered).toBe(NO_VIEW_READING);
  });

  it("treats every other unusable value as a missing reading too", () => {
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, null, undefined]) {
      expect(formatViewCount(bad as number)).toBe(NO_VIEW_READING);
    }
  });

  it("renders a real reading as a compact number", () => {
    expect(formatViewCount(1)).toBe("1");
    expect(formatViewCount(412)).toBe("412");
    expect(formatViewCount(999)).toBe("999");
    expect(formatViewCount(9_400)).toBe("9.4K");
    expect(formatViewCount(1_200_000)).toBe("1.2M");
  });

  it("keeps the smallest real reading distinguishable from a missing one", () => {
    expect(formatViewCount(1)).not.toBe(formatViewCount(0));
  });
});
