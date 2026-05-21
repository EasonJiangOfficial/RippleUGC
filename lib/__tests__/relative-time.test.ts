/**
 * Tests for lib/relative-time.ts — the date-fns-backed replacement for dayjs's
 * `.fromNow()` (audit P2-10).
 */
import { describe, it, expect } from "vitest";
import { timeAgo } from "../relative-time";

describe("timeAgo", () => {
  it("returns empty string for null/undefined", () => {
    expect(timeAgo(null)).toBe("");
    expect(timeAgo(undefined)).toBe("");
  });

  it("returns empty string for an invalid date", () => {
    expect(timeAgo("not-a-date")).toBe("");
    expect(timeAgo(NaN)).toBe("");
  });

  it("produces a past suffix for an earlier time", () => {
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    expect(timeAgo(twoHoursAgo)).toMatch(/ago$/);
  });

  it("produces a future suffix for a later time", () => {
    const inThreeHours = new Date(Date.now() + 3 * 60 * 60 * 1000);
    expect(timeAgo(inThreeHours)).toMatch(/^in /);
  });

  it("accepts Date, ISO string, and timestamp inputs", () => {
    const past = Date.now() - 24 * 60 * 60 * 1000;
    expect(timeAgo(new Date(past))).toMatch(/ago$/);
    expect(timeAgo(new Date(past).toISOString())).toMatch(/ago$/);
    expect(timeAgo(past)).toMatch(/ago$/);
  });
});
