/**
 * Tests for the shared ScheduledPost field helpers — the hashtag stripper and
 * caption clamp used by the reference-video caption auto-fill, plus the script
 * clamp.
 */
import { describe, it, expect } from "vitest";
import {
  stripHashtags,
  clampDescription,
  clampScript,
  DESCRIPTION_MAX_LENGTH,
  SCRIPT_MAX_LENGTH,
} from "@/lib/posts/constants";

describe("stripHashtags", () => {
  it("removes a trailing hashtag block and trims", () => {
    expect(stripHashtags("New hook that works 🔥 #fyp #viral #product")).toBe(
      "New hook that works 🔥",
    );
  });

  it("removes inline and leading hashtags, collapsing the leftover spaces", () => {
    expect(stripHashtags("#fyp Amazing product #ad here")).toBe(
      "Amazing product here",
    );
  });

  it("keeps line structure, dropping hashtag-only trailing lines", () => {
    expect(stripHashtags("Caption line one\nline two\n\n#fyp #viral #glow_up")).toBe(
      "Caption line one\nline two",
    );
  });

  it("handles unicode hashtags (letters + numbers + underscore)", () => {
    expect(stripHashtags("Café time #café2024 #glow_up done")).toBe(
      "Café time done",
    );
  });

  it("returns empty string for a hashtag-only caption", () => {
    expect(stripHashtags("#fyp #viral #foryou")).toBe("");
  });

  it("leaves a caption with no hashtags untouched (aside from trim)", () => {
    expect(stripHashtags("  Just a plain caption  ")).toBe("Just a plain caption");
  });

  it("leaves a numeric '#1' (a rank, not a hashtag) untouched", () => {
    // Real hashtags require a letter — '#1' / '#100' are not stripped.
    expect(stripHashtags("Rated #1 in taste")).toBe("Rated #1 in taste");
  });

  it("still strips alphanumeric tags that contain a letter", () => {
    expect(stripHashtags("great deal #save20 today")).toBe("great deal today");
  });
});

describe("clampDescription", () => {
  it("returns short text unchanged (trimmed)", () => {
    expect(clampDescription("  hello  ")).toBe("hello");
  });

  it("clamps over-limit text at a word boundary near the cap", () => {
    const long = "word ".repeat(600).trim(); // 3000 chars, well over 2200
    const out = clampDescription(long);
    expect(out.length).toBeLessThanOrEqual(DESCRIPTION_MAX_LENGTH);
    expect(out.endsWith(" ")).toBe(false); // no trailing space / mid-word cut
    expect(out.startsWith("word")).toBe(true);
  });
});

describe("clampScript", () => {
  it("clamps to the script contract length", () => {
    const long = "a ".repeat(4000).trim(); // 8000 chars
    expect(clampScript(long).length).toBeLessThanOrEqual(SCRIPT_MAX_LENGTH);
  });
});
