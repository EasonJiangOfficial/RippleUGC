/**
 * The community "Inspo channel" install state: bound to the community AND the
 * leader who started it, kept apart from the brand flow's state, and tamper-
 * proof. Real HMAC (NEXTAUTH_SECRET), no mocks.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  createBrandOAuthState,
  oauthStateKind,
  verifyBrandOAuthState,
  verifyCommunityOAuthState,
} from "../oauth-state";

function rewriteBody(token: string, patch: Record<string, unknown>): string {
  const [body, sig] = token.split(".");
  const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  return `${Buffer.from(JSON.stringify({ ...payload, ...patch }), "utf8").toString("base64url")}.${sig}`;
}

describe("community install OAuth state", () => {
  beforeEach(() => {
    process.env.NEXTAUTH_SECRET = "test-secret";
  });
  afterEach(() => {
    vi.useRealTimers();
    delete process.env.NEXTAUTH_SECRET;
  });

  it("round-trips the community AND the user it was minted for", () => {
    const token = createBrandOAuthState("community-1", { kind: "community", userId: "leader-1" });
    expect(verifyCommunityOAuthState(token)).toEqual({ communityId: "community-1", userId: "leader-1" });
    expect(oauthStateKind(token)).toBe("community");
  });

  it("the brand verifier refuses a community state, and the community verifier refuses a brand state", () => {
    const community = createBrandOAuthState("community-1", { kind: "community", userId: "leader-1" });
    const brand = createBrandOAuthState("brand-1");
    expect(verifyBrandOAuthState(community)).toBeNull();
    expect(verifyCommunityOAuthState(brand)).toBeNull();
    expect(verifyBrandOAuthState(brand)).toBe("brand-1");
    expect(oauthStateKind(brand)).toBe("brand");
  });

  it("rejects a tampered org or user (the signature no longer matches)", () => {
    const token = createBrandOAuthState("community-1", { kind: "community", userId: "leader-1" });
    expect(verifyCommunityOAuthState(rewriteBody(token, { b: "community-2" }))).toBeNull();
    expect(verifyCommunityOAuthState(rewriteBody(token, { u: "attacker" }))).toBeNull();
  });

  it("rejects a brand state re-labelled as a community one, so a forged kind gains nothing", () => {
    const brand = createBrandOAuthState("community-1");
    const relabelled = rewriteBody(brand, { k: "community", u: "leader-1" });
    expect(oauthStateKind(relabelled)).toBe("community"); // the hint is unverified, by design
    expect(verifyCommunityOAuthState(relabelled)).toBeNull(); // the verifier is not
  });

  it("rejects a token signed with another secret, and an expired one", () => {
    const token = createBrandOAuthState("community-1", { kind: "community", userId: "leader-1" });
    process.env.NEXTAUTH_SECRET = "other-secret";
    expect(verifyCommunityOAuthState(token)).toBeNull();

    process.env.NEXTAUTH_SECRET = "test-secret";
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-22T12:00:00.000Z"));
    const old = createBrandOAuthState("community-1", { kind: "community", userId: "leader-1" });
    vi.setSystemTime(new Date("2026-10-22T12:10:01.000Z"));
    expect(verifyCommunityOAuthState(old)).toBeNull();
  });

  it("the kind hint never throws on junk", () => {
    expect(oauthStateKind(null)).toBe("brand");
    expect(oauthStateKind("")).toBe("brand");
    expect(oauthStateKind("not-a-token")).toBe("brand");
    expect(oauthStateKind("%%%.sig")).toBe("brand");
  });
});
