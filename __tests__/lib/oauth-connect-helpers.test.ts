/**
 * Tests for the Connect-button OAuth-completion helpers.
 *
 * These helpers feed the campaign-page success toast + post-connect polling
 * loop. They live in pure-function-land (no React, no Next, no network)
 * specifically so the user-visible behaviour can be locked down here:
 *
 *   - The success toast NEVER says "TikTok connected" for a YouTube
 *     connection (regression: prior ternary defaulted to TikTok for any
 *     unrecognised platform value).
 *   - YouTube does NOT trigger Post-For-Me reconcile + scrape + matching
 *     polling (regression: spinner stuck for ~110 seconds because PFM
 *     phases run against an account that PFM doesn't manage).
 */
import { describe, it, expect } from "vitest";
import {
  GENERIC_PLATFORM_LABEL,
  PFM_MANAGED_PLATFORMS,
  PLATFORM_LABELS,
  SUPPORTED_PLATFORMS,
  isPfmManaged,
  normalisePlatform,
  resolvePlatformLabel,
} from "@/lib/oauth-connect-helpers";

describe("oauth-connect-helpers — platform constants", () => {
  it("PFM-managed list covers Instagram and TikTok only", () => {
    expect([...PFM_MANAGED_PLATFORMS].sort()).toEqual(["instagram", "tiktok"]);
  });

  it("supported list includes YouTube alongside the PFM platforms", () => {
    expect([...SUPPORTED_PLATFORMS].sort()).toEqual([
      "instagram",
      "tiktok",
      "youtube",
    ]);
  });

  it("PLATFORM_LABELS has a display label for every supported platform", () => {
    for (const p of SUPPORTED_PLATFORMS) {
      expect(PLATFORM_LABELS[p]).toBeTruthy();
    }
  });
});

describe("normalisePlatform", () => {
  it("returns lowercase canonical key for known platforms", () => {
    expect(normalisePlatform("instagram")).toBe("instagram");
    expect(normalisePlatform("tiktok")).toBe("tiktok");
    expect(normalisePlatform("youtube")).toBe("youtube");
  });

  it("is case-insensitive", () => {
    expect(normalisePlatform("YOUTUBE")).toBe("youtube");
    expect(normalisePlatform("YouTube")).toBe("youtube");
    expect(normalisePlatform("Instagram")).toBe("instagram");
    expect(normalisePlatform("TIKTOK")).toBe("tiktok");
  });

  it("trims surrounding whitespace", () => {
    expect(normalisePlatform("  youtube ")).toBe("youtube");
    expect(normalisePlatform("\ntiktok\t")).toBe("tiktok");
  });

  it("returns null for unrecognised, empty, or non-string input", () => {
    expect(normalisePlatform("facebook")).toBeNull();
    expect(normalisePlatform("")).toBeNull();
    expect(normalisePlatform("   ")).toBeNull();
    expect(normalisePlatform(null)).toBeNull();
    expect(normalisePlatform(undefined)).toBeNull();
    // Defensive: callers may pass through whatever lands on a postMessage
    // payload, so a wrong-type value must not throw.
    expect(normalisePlatform(123 as unknown as string)).toBeNull();
  });
});

describe("resolvePlatformLabel", () => {
  it("returns the canonical display label for each supported platform", () => {
    expect(resolvePlatformLabel("instagram")).toBe("Instagram");
    expect(resolvePlatformLabel("tiktok")).toBe("TikTok");
    expect(resolvePlatformLabel("youtube")).toBe("YouTube");
  });

  it("is case-insensitive (YouTube success toast must not say TikTok)", () => {
    expect(resolvePlatformLabel("YOUTUBE")).toBe("YouTube");
    expect(resolvePlatformLabel("YouTube")).toBe("YouTube");
    expect(resolvePlatformLabel("INSTAGRAM")).toBe("Instagram");
    expect(resolvePlatformLabel("TIKTOK")).toBe("TikTok");
  });

  it("trims whitespace before looking up", () => {
    expect(resolvePlatformLabel("  youtube")).toBe("YouTube");
    expect(resolvePlatformLabel(" tiktok ")).toBe("TikTok");
  });

  it("falls back to a generic label for unknown / empty / null input", () => {
    // CRITICAL: regression guard — used to fall through to "TikTok" for any
    // unrecognised string, which mis-labelled YouTube success toasts.
    expect(resolvePlatformLabel("facebook")).toBe(GENERIC_PLATFORM_LABEL);
    expect(resolvePlatformLabel("")).toBe(GENERIC_PLATFORM_LABEL);
    expect(resolvePlatformLabel(null)).toBe(GENERIC_PLATFORM_LABEL);
    expect(resolvePlatformLabel(undefined)).toBe(GENERIC_PLATFORM_LABEL);
    expect(resolvePlatformLabel("Account")).toBe(GENERIC_PLATFORM_LABEL);
  });
});

describe("isPfmManaged", () => {
  it("returns true for Instagram and TikTok", () => {
    expect(isPfmManaged("instagram")).toBe(true);
    expect(isPfmManaged("tiktok")).toBe(true);
  });

  it("returns false for YouTube (direct Prisma save, not PFM)", () => {
    // CRITICAL: regression guard — running the PFM phases for YouTube is
    // what made the connect spinner hang for ~110 seconds.
    expect(isPfmManaged("youtube")).toBe(false);
  });

  it("is case-insensitive (callers pass UPPERCASE state-machine values)", () => {
    expect(isPfmManaged("INSTAGRAM")).toBe(true);
    expect(isPfmManaged("TIKTOK")).toBe(true);
    expect(isPfmManaged("YOUTUBE")).toBe(false);
  });

  it("returns false for unknown / empty / null input (no PFM polling on garbage)", () => {
    expect(isPfmManaged("facebook")).toBe(false);
    expect(isPfmManaged("")).toBe(false);
    expect(isPfmManaged(null)).toBe(false);
    expect(isPfmManaged(undefined)).toBe(false);
  });
});
