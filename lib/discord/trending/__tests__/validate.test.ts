/**
 * validateTrendingFeedInput is the ONE cadence/ceiling validator shared by
 * the org-scoped brand route and the admin platform-feed route. This is
 * where the exhaustive matrix lives — both routes' own tests assert wiring
 * (a good value round-trips, a bad value 400s) against THIS validator rather
 * than re-deriving the matrix, so the two callers structurally cannot drift.
 */
import { describe, it, expect } from "vitest";
import {
  validateTrendingFeedInput,
  VALID_CADENCES,
  MAX_PER_DROP_CEILING,
  RECENCY_DAYS_CEILING,
} from "@/lib/discord/trending/validate";

describe("validateTrendingFeedInput", () => {
  it("rejects a missing channelId", () => {
    const result = validateTrendingFeedInput({});
    expect(result).toEqual({ ok: false, error: "channelId is required" });
  });

  it("rejects a whitespace-only channelId", () => {
    const result = validateTrendingFeedInput({ channelId: "   " });
    expect(result.ok).toBe(false);
  });

  it("rejects an invalid cadence", () => {
    const result = validateTrendingFeedInput({ channelId: "c1", cadence: "HOURLY" });
    expect(result).toEqual({
      ok: false,
      error: `cadence must be one of ${[...VALID_CADENCES].join(", ")}`,
    });
  });

  it("rejects maxPerDrop below 1 and above the ceiling", () => {
    expect(validateTrendingFeedInput({ channelId: "c1", maxPerDrop: 0 }).ok).toBe(false);
    expect(
      validateTrendingFeedInput({ channelId: "c1", maxPerDrop: MAX_PER_DROP_CEILING + 1 }).ok,
    ).toBe(false);
    expect(
      validateTrendingFeedInput({ channelId: "c1", maxPerDrop: MAX_PER_DROP_CEILING }).ok,
    ).toBe(true);
  });

  it("rejects recencyDays below 1 and above the ceiling", () => {
    expect(validateTrendingFeedInput({ channelId: "c1", recencyDays: 0 }).ok).toBe(false);
    expect(
      validateTrendingFeedInput({ channelId: "c1", recencyDays: RECENCY_DAYS_CEILING + 1 }).ok,
    ).toBe(false);
    expect(
      validateTrendingFeedInput({ channelId: "c1", recencyDays: RECENCY_DAYS_CEILING }).ok,
    ).toBe(true);
  });

  it("defaults cadence DAILY, maxPerDrop 3, recencyDays 14, enabled false, channelName null", () => {
    const result = validateTrendingFeedInput({ channelId: "c1" });
    expect(result).toEqual({
      ok: true,
      value: {
        channelId: "c1",
        channelName: null,
        enabled: false,
        cadence: "DAILY",
        maxPerDrop: 3,
        recencyDays: 14,
      },
    });
  });

  it("trims channelId and passes through explicit valid fields", () => {
    const result = validateTrendingFeedInput({
      channelId: "  c1  ",
      channelName: "general",
      enabled: true,
      cadence: "WEEKLY",
      maxPerDrop: 5,
      recencyDays: 30,
    });
    expect(result).toEqual({
      ok: true,
      value: {
        channelId: "c1",
        channelName: "general",
        enabled: true,
        cadence: "WEEKLY",
        maxPerDrop: 5,
        recencyDays: 30,
      },
    });
  });

  it("ignores a non-integer maxPerDrop/recencyDays and falls back to the default", () => {
    const result = validateTrendingFeedInput({ channelId: "c1", maxPerDrop: 2.5, recencyDays: 7.1 });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.maxPerDrop).toBe(3);
      expect(result.value.recencyDays).toBe(14);
    }
  });
});
