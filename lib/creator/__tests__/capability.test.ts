/**
 * Unit tests for the canonical creator-capability predicate (dual-account F2).
 * This decides whether an account may reach a CREATOR-native surface, so its
 * truth table is a security boundary — test every role × flag combination,
 * including the ones that MUST stay denied (VA, non-enabled BRAND).
 */
import { describe, it, expect } from "vitest";
import { isCreatorCapable } from "@/lib/creator/capability";

describe("isCreatorCapable", () => {
  it("is TRUE for a classic CREATOR (flag irrelevant)", () => {
    expect(isCreatorCapable({ role: "CREATOR" })).toBe(true);
    expect(isCreatorCapable({ role: "CREATOR", isCreatorEnabled: false })).toBe(
      true,
    );
    expect(isCreatorCapable({ role: "CREATOR", isCreatorEnabled: null })).toBe(
      true,
    );
  });

  it("is TRUE for a BRAND owner / community leader who opted in", () => {
    expect(isCreatorCapable({ role: "BRAND", isCreatorEnabled: true })).toBe(
      true,
    );
  });

  it("is FALSE for a BRAND account that has NOT opted in", () => {
    expect(isCreatorCapable({ role: "BRAND", isCreatorEnabled: false })).toBe(
      false,
    );
    expect(isCreatorCapable({ role: "BRAND", isCreatorEnabled: null })).toBe(
      false,
    );
    expect(isCreatorCapable({ role: "BRAND" })).toBe(false);
  });

  it("is FALSE for a dedicated VA account — even if the flag is somehow set", () => {
    // A dedicated AccountRole.VA must gain NOTHING from this predicate.
    expect(isCreatorCapable({ role: "VA" })).toBe(false);
    expect(isCreatorCapable({ role: "VA", isCreatorEnabled: true })).toBe(false);
  });

  it("is FALSE for null / undefined / unknown role", () => {
    expect(isCreatorCapable(null)).toBe(false);
    expect(isCreatorCapable(undefined)).toBe(false);
    expect(isCreatorCapable({})).toBe(false);
    expect(isCreatorCapable({ role: "ADMIN", isCreatorEnabled: true })).toBe(
      false,
    );
    expect(isCreatorCapable({ role: null })).toBe(false);
  });

  it("requires isCreatorEnabled to be strictly TRUE for BRAND (not a truthy string)", () => {
    // Guards against a coercion bug — only the boolean true opens the surface.
    expect(
      isCreatorCapable({
        role: "BRAND",
        isCreatorEnabled: "true" as unknown as boolean,
      }),
    ).toBe(false);
  });
});
