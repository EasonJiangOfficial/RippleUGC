import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { parseWorkspacePeriod } from "@/lib/workspace/period";

describe("parseWorkspacePeriod", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-05T12:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("defaults to 30d when param is missing or unknown", () => {
    expect(parseWorkspacePeriod(null).period).toBe("30d");
    expect(parseWorkspacePeriod("invalid").period).toBe("30d");
  });

  it("returns 7d and 90d periods with matching since dates", () => {
    const seven = parseWorkspacePeriod("7d");
    expect(seven.period).toBe("7d");
    expect(seven.since.toISOString()).toBe("2026-06-28T12:00:00.000Z");

    const ninety = parseWorkspacePeriod("90d");
    expect(ninety.period).toBe("90d");
    expect(ninety.since.toISOString()).toBe("2026-04-06T12:00:00.000Z");
  });
});
