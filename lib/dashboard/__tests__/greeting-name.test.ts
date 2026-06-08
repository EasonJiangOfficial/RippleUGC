/**
 * Unit tests for `resolveGreetingName` (lib/dashboard/greeting-name.ts) — the
 * dashboard greeting name selection (BUG 2).
 *
 * The bug: while a community/brand LEADER does a read-only "View as" of a
 * creator, the dashboard greeted "Good morning, Creator Catalyst" (the brand /
 * leader name) instead of the impersonated CREATOR. This helper must pick the
 * impersonated creator's name when impersonating, and the session user's name
 * otherwise — mirroring how the Sidebar swaps its profile name.
 */
import { describe, it, expect } from "vitest";
import { resolveGreetingName } from "@/lib/dashboard/greeting-name";

describe("resolveGreetingName — impersonating (View as)", () => {
  it("uses the IMPERSONATED creator's name, NOT the leader/session name", () => {
    expect(
      resolveGreetingName(true, "Jomar", "Creator Catalyst"),
    ).toBe("Jomar");
  });

  it("falls back to 'Creator' when impersonating but the creator name is null", () => {
    expect(resolveGreetingName(true, null, "Creator Catalyst")).toBe("Creator");
  });

  it("falls back to 'Creator' when impersonating but the creator name is empty", () => {
    expect(resolveGreetingName(true, "", "Creator Catalyst")).toBe("Creator");
  });

  it("ignores the session name entirely while impersonating", () => {
    // Even with a present session name, the creator name wins.
    expect(resolveGreetingName(true, "Aria", "Leader Brand")).toBe("Aria");
  });
});

describe("resolveGreetingName — normal (not impersonating)", () => {
  it("uses the session user's name when not impersonating", () => {
    expect(resolveGreetingName(false, null, "Jess")).toBe("Jess");
  });

  it("ignores any leftover impersonated name when not impersonating", () => {
    // Defensive: if a stale creator name is passed but impersonating=false,
    // the session name must still win.
    expect(resolveGreetingName(false, "Jomar", "Jess")).toBe("Jess");
  });

  it("falls back to 'Creator' when not impersonating and session name is null", () => {
    expect(resolveGreetingName(false, null, null)).toBe("Creator");
  });

  it("falls back to 'Creator' when not impersonating and session name is undefined", () => {
    expect(resolveGreetingName(false, null, undefined)).toBe("Creator");
  });

  it("falls back to 'Creator' when not impersonating and session name is empty", () => {
    expect(resolveGreetingName(false, null, "")).toBe("Creator");
  });
});
