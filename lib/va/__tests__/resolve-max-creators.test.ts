import { describe, it, expect } from "vitest";
import { resolveVaMaxCreators, VA_MAX_CREATORS } from "@/lib/va/session";

describe("resolveVaMaxCreators", () => {
  it("keeps 3 as the exported default cap", () => {
    expect(VA_MAX_CREATORS).toBe(3);
  });

  it("falls back to the default when the VA has no profile row (null)", () => {
    expect(resolveVaMaxCreators(null)).toBe(3);
  });

  it("falls back to the default when the profile is undefined", () => {
    expect(resolveVaMaxCreators(undefined)).toBe(3);
  });

  it("returns the VA's own maxCreators when present (raised)", () => {
    expect(resolveVaMaxCreators({ maxCreators: 5 })).toBe(5);
  });

  it("returns the VA's own maxCreators when present (lowered)", () => {
    expect(resolveVaMaxCreators({ maxCreators: 1 })).toBe(1);
  });

  it("does NOT treat an explicit maxCreators of 0 as the default (nullish, not falsy)", () => {
    // Guards against `||` — a stored 0 (should never happen given the min-1
    // zod, but defense-in-depth) must NOT silently become the default 3.
    expect(resolveVaMaxCreators({ maxCreators: 0 })).toBe(0);
  });
});
