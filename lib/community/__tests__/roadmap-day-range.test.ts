import { describe, it, expect } from "vitest";
import {
  formatDayRange,
  startOffsetOf,
  canonicalStartOffset,
  dueDateFor,
  stepStatus,
  weekIndexFor,
} from "@/lib/community/roadmap-dates";

describe("formatDayRange", () => {
  it("renders a single day when start is null", () => {
    expect(formatDayRange(null, 0)).toBe("Day 1");
    expect(formatDayRange(null, 4)).toBe("Day 5");
  });
  it("renders a range 1-indexed", () => {
    expect(formatDayRange(0, 2)).toBe("Days 1–3");
    expect(formatDayRange(5, 7)).toBe("Days 6–8");
  });
  it("collapses start == end to a single day", () => {
    expect(formatDayRange(2, 2)).toBe("Day 3");
  });
  it("treats start > end defensively as a single day on the deadline", () => {
    expect(formatDayRange(5, 2)).toBe("Day 3");
  });
});

describe("startOffsetOf", () => {
  it("uses the deadline when there's no explicit start (single day)", () => {
    expect(startOffsetOf({ startDayOffset: null, dueDayOffset: 4 })).toBe(4);
  });
  it("uses the explicit start for a range", () => {
    expect(startOffsetOf({ startDayOffset: 1, dueDayOffset: 4 })).toBe(1);
  });
});

describe("canonicalStartOffset", () => {
  it("stores null for an absent start", () => {
    expect(canonicalStartOffset(undefined, 4)).toBeNull();
    expect(canonicalStartOffset(null, 4)).toBeNull();
  });
  it("stores the start for a genuine range", () => {
    expect(canonicalStartOffset(1, 4)).toBe(1);
    expect(canonicalStartOffset(0, 2)).toBe(0);
  });
  it("canonicalizes a single-day window (start == end) to null", () => {
    expect(canonicalStartOffset(4, 4)).toBeNull();
  });
  it("canonicalizes an invalid start >= end to null (caller validates start > end)", () => {
    expect(canonicalStartOffset(5, 4)).toBeNull();
  });
});

describe("overdue keys off the END (deadline), not the start", () => {
  const joined = new Date("2026-01-01T00:00:00.000Z");
  it("a range whose END passed is overdue even though the start is far in the past", () => {
    // window days 1–3 → end offset 2 → due 2026-01-03; now is 2026-01-05.
    const due = dueDateFor(joined, 2);
    expect(stepStatus(due, null, new Date("2026-01-05T12:00:00.000Z"))).toBe(
      "overdue",
    );
  });
  it("a range still within its END is not overdue", () => {
    const due = dueDateFor(joined, 6); // end day 7
    expect(stepStatus(due, null, new Date("2026-01-04T12:00:00.000Z"))).toBe(
      "upcoming",
    );
  });
  it("completion always wins", () => {
    const due = dueDateFor(joined, 0);
    expect(
      stepStatus(due, new Date("2026-02-01T00:00:00.000Z"), new Date("2026-03-01T00:00:00.000Z")),
    ).toBe("done");
  });
});

describe("week grouping uses whichever offset it's given", () => {
  it("buckets by 7-day weeks, 1-indexed", () => {
    expect(weekIndexFor(0)).toBe(1);
    expect(weekIndexFor(6)).toBe(1);
    expect(weekIndexFor(7)).toBe(2);
    expect(weekIndexFor(13)).toBe(2);
  });
});
