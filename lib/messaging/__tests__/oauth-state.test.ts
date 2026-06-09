/**
 * Brand-scoped OAuth state token: round-trips the brandId, rejects forgery,
 * tampering, and expiry.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createBrandOAuthState, verifyBrandOAuthState } from "../oauth-state";

describe("brand OAuth state", () => {
  beforeEach(() => {
    process.env.NEXTAUTH_SECRET = "test-signing-secret";
  });

  it("round-trips the brandId for a freshly minted token", () => {
    const token = createBrandOAuthState("brand-123");
    expect(verifyBrandOAuthState(token)).toBe("brand-123");
  });

  it("rejects a tampered body (signature no longer matches)", () => {
    const token = createBrandOAuthState("brand-123");
    const [body, sig] = token.split(".");
    const forgedBody = Buffer.from(
      JSON.stringify({ b: "attacker-brand", t: Date.now() }),
    ).toString("base64url");
    expect(verifyBrandOAuthState(`${forgedBody}.${sig}`)).toBeNull();
    // sanity: the original still verifies
    expect(verifyBrandOAuthState(`${body}.${sig}`)).toBe("brand-123");
  });

  it("rejects a token signed with a different secret", () => {
    const token = createBrandOAuthState("brand-123");
    process.env.NEXTAUTH_SECRET = "different-secret";
    expect(verifyBrandOAuthState(token)).toBeNull();
  });

  it("rejects malformed / empty tokens without throwing", () => {
    expect(verifyBrandOAuthState(null)).toBeNull();
    expect(verifyBrandOAuthState("")).toBeNull();
    expect(verifyBrandOAuthState("no-dot")).toBeNull();
    expect(verifyBrandOAuthState("a.b.c")).toBeNull();
  });

  it("rejects an expired token (>10 min old)", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-09T00:00:00Z"));
    const token = createBrandOAuthState("brand-123");
    // Advance 11 minutes.
    vi.setSystemTime(new Date("2026-06-09T00:11:00Z"));
    expect(verifyBrandOAuthState(token)).toBeNull();
    vi.useRealTimers();
  });
});
