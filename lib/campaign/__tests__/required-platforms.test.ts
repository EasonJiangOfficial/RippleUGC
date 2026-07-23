import { describe, expect, it } from "vitest";
import {
  PLATFORM_LABELS,
  REQUIRED_PLATFORM_OPTIONS,
  isRequiredPlatform,
  missingRequiredPlatforms,
  parseRequiredPlatforms,
} from "@/lib/campaign/required-platforms";

describe("REQUIRED_PLATFORM_OPTIONS", () => {
  it("is exactly the four supported platforms, Platform-enum order", () => {
    expect(REQUIRED_PLATFORM_OPTIONS).toEqual([
      "INSTAGRAM",
      "TIKTOK",
      "YOUTUBE",
      "FACEBOOK",
    ]);
  });
});

describe("PLATFORM_LABELS", () => {
  it("labels Facebook as 'Facebook Reels' per the owner's wording", () => {
    expect(PLATFORM_LABELS.FACEBOOK).toBe("Facebook Reels");
  });

  it("has a human label for every option", () => {
    for (const p of REQUIRED_PLATFORM_OPTIONS) {
      expect(PLATFORM_LABELS[p]).toBeTruthy();
    }
  });
});

describe("isRequiredPlatform", () => {
  it("accepts each of the four enum values", () => {
    for (const p of REQUIRED_PLATFORM_OPTIONS) {
      expect(isRequiredPlatform(p)).toBe(true);
    }
  });

  it("rejects an unknown platform value", () => {
    expect(isRequiredPlatform("SNAPCHAT")).toBe(false);
    expect(isRequiredPlatform("instagram")).toBe(false); // case-sensitive — enum is upper
    expect(isRequiredPlatform("")).toBe(false);
    expect(isRequiredPlatform(null)).toBe(false);
    expect(isRequiredPlatform(42)).toBe(false);
  });
});

describe("parseRequiredPlatforms", () => {
  it("accepts an empty array (no requirement, today's default)", () => {
    expect(parseRequiredPlatforms([])).toEqual([]);
  });

  it("accepts a valid subset, preserving input order", () => {
    expect(parseRequiredPlatforms(["TIKTOK", "INSTAGRAM"])).toEqual([
      "TIKTOK",
      "INSTAGRAM",
    ]);
  });

  it("dedupes repeated values", () => {
    expect(parseRequiredPlatforms(["TIKTOK", "TIKTOK", "YOUTUBE"])).toEqual([
      "TIKTOK",
      "YOUTUBE",
    ]);
  });

  it("rejects an unknown platform value (schema validation)", () => {
    expect(parseRequiredPlatforms(["INSTAGRAM", "SNAPCHAT"])).toBeNull();
  });

  it("rejects a non-array payload", () => {
    expect(parseRequiredPlatforms("INSTAGRAM")).toBeNull();
    expect(parseRequiredPlatforms(null)).toBeNull();
    expect(parseRequiredPlatforms(undefined)).toBeNull();
    expect(parseRequiredPlatforms({ 0: "INSTAGRAM" })).toBeNull();
  });

  it("rejects an array with a non-string entry", () => {
    expect(parseRequiredPlatforms(["INSTAGRAM", 1])).toBeNull();
  });
});

describe("missingRequiredPlatforms", () => {
  it("returns [] when nothing is required", () => {
    expect(missingRequiredPlatforms([], ["INSTAGRAM"])).toEqual([]);
  });

  it("returns [] when every required platform is connected", () => {
    expect(
      missingRequiredPlatforms(["INSTAGRAM", "TIKTOK"], ["TIKTOK", "INSTAGRAM", "YOUTUBE"]),
    ).toEqual([]);
  });

  it("returns the required platforms with no connected account, canonical order", () => {
    expect(
      missingRequiredPlatforms(
        ["FACEBOOK", "INSTAGRAM", "TIKTOK"],
        ["INSTAGRAM"],
      ),
    ).toEqual(["TIKTOK", "FACEBOOK"]);
  });

  it("is case-insensitive against the connected list", () => {
    expect(missingRequiredPlatforms(["INSTAGRAM"], ["instagram"])).toEqual([]);
  });

  it("treats no connected accounts as every required platform missing", () => {
    expect(missingRequiredPlatforms(["YOUTUBE", "FACEBOOK"], [])).toEqual([
      "YOUTUBE",
      "FACEBOOK",
    ]);
  });

  it("ignores an unknown/garbage required entry rather than throwing", () => {
    expect(missingRequiredPlatforms(["SNAPCHAT", "TIKTOK"], [])).toEqual([
      "TIKTOK",
    ]);
  });
});
