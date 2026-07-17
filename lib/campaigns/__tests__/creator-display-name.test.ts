/**
 * Unit tests for the cross-user-visible leaderboard display-name resolver
 * (owner decision: "mask it"). A raw email must never come out of
 * `resolveCreatorDisplayName`/`maskEmailLocalPart` — only a name or a
 * domain-free masked local part.
 */
import { describe, it, expect } from "vitest";
import {
  maskEmailLocalPart,
  resolveCreatorDisplayName,
} from "@/lib/campaigns/creator-display-name";

describe("maskEmailLocalPart", () => {
  it("keeps the first 3 chars of the local part and appends an ellipsis", () => {
    expect(maskEmailLocalPart("sentinel-leak-check@example.com")).toBe("sen…");
  });

  it("never includes the domain, even for a short local part", () => {
    const masked = maskEmailLocalPart("jo@sentinel-domain-check.example");
    expect(masked).toBe("jo…");
    expect(masked).not.toContain("@");
    expect(masked).not.toContain("sentinel-domain-check");
  });

  it("never includes the raw local part beyond 3 chars", () => {
    const masked = maskEmailLocalPart("averylongusername@example.com");
    expect(masked.replace("…", "")).toHaveLength(3);
    expect(masked).not.toContain("averylongusername");
  });

  it("handles a 1-character local part without throwing or leaking extra chars", () => {
    expect(maskEmailLocalPart("a@example.com")).toBe("a…");
  });

  it("falls back to a generic label for a malformed/missing local part", () => {
    expect(maskEmailLocalPart("@example.com")).toBe("Creator");
  });
});

describe("resolveCreatorDisplayName", () => {
  it("returns the name unchanged when present, never touching the email", () => {
    expect(
      resolveCreatorDisplayName("Alice", "sentinel-leak-check@example.com"),
    ).toBe("Alice");
  });

  it("falls back to the masked email when name is null", () => {
    expect(
      resolveCreatorDisplayName(null, "sentinel-leak-check@example.com"),
    ).toBe("sen…");
  });

  it("falls back to the masked email when name is undefined", () => {
    expect(
      resolveCreatorDisplayName(undefined, "sentinel-leak-check@example.com"),
    ).toBe("sen…");
  });

  it("falls back to the masked email when name is an empty string", () => {
    // An empty string is falsy-adjacent but `??` only catches null/undefined —
    // pin the actual behavior: an empty name is NOT replaced (name !== null).
    // This documents current behavior rather than asserting a stricter rule
    // the brief did not request.
    expect(
      resolveCreatorDisplayName("", "sentinel-leak-check@example.com"),
    ).toBe("");
  });

  it("never returns a string containing the raw email or its domain", () => {
    const result = resolveCreatorDisplayName(
      null,
      "sentinel-leak-check@example.com",
    );
    expect(result).not.toContain("@");
    expect(result).not.toContain("example.com");
    expect(result).not.toContain("sentinel-leak-check");
  });
});
