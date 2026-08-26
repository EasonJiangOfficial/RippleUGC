import { describe, it, expect } from "vitest";
import { hasVisibleBio, visibleText } from "@/lib/marketplace/visible-text";

describe("visibleText", () => {
  it("returns null for empty, whitespace, and missing values", () => {
    expect(visibleText(null)).toBeNull();
    expect(visibleText(undefined)).toBeNull();
    expect(visibleText("")).toBeNull();
    expect(visibleText("   \n\t")).toBeNull();
  });

  it("keeps a real bio", () => {
    expect(visibleText("  Hello brands  ")).toBe("Hello brands");
  });
});

describe("hasVisibleBio", () => {
  it("is false when the bio would reserve an empty hole", () => {
    expect(hasVisibleBio(null)).toBe(false);
    expect(hasVisibleBio("   ")).toBe(false);
  });

  it("is true when a readable bio exists", () => {
    expect(hasVisibleBio("I make UGC for study apps.")).toBe(true);
  });
});
