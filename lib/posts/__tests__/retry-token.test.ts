/**
 * Tests for the stateless, HMAC-signed retry token (lib/posts/retry-token.ts).
 *
 * Security properties under test:
 *   - a freshly signed token round-trips to its { postId, targetId }
 *   - tampering with the body or the signature is rejected (forgery)
 *   - an expired token is rejected
 *   - malformed / empty / no-dot / wrong-secret tokens are rejected
 *   - a token is scoped to exactly one (postId, targetId)
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  signRetryToken,
  verifyRetryToken,
  RETRY_TOKEN_TTL_MS,
} from "@/lib/posts/retry-token";

const SECRET = "test-nextauth-secret-aaaaaaaaaaaaaaaaaaaa";

beforeEach(() => {
  process.env.NEXTAUTH_SECRET = SECRET;
});

afterEach(() => {
  process.env.NEXTAUTH_SECRET = SECRET;
});

describe("signRetryToken / verifyRetryToken", () => {
  it("round-trips a valid token to its ids", () => {
    const token = signRetryToken({ postId: "sp_1", targetId: "pt_1" });
    expect(verifyRetryToken(token)).toEqual({
      postId: "sp_1",
      targetId: "pt_1",
    });
  });

  it("is scoped to exactly the signed (postId, targetId)", () => {
    const token = signRetryToken({ postId: "sp_abc", targetId: "pt_xyz" });
    const v = verifyRetryToken(token);
    expect(v?.postId).toBe("sp_abc");
    expect(v?.targetId).toBe("pt_xyz");
  });

  it("rejects a token with a tampered body (forgery)", () => {
    const token = signRetryToken({ postId: "sp_1", targetId: "pt_1" });
    const dot = token.lastIndexOf(".");
    const sig = token.slice(dot + 1);
    // Forge a new body claiming a different target, keep the old signature.
    const forgedBody = Buffer.from(
      JSON.stringify({
        postId: "sp_1",
        targetId: "pt_ATTACKER",
        exp: Date.now() + RETRY_TOKEN_TTL_MS,
      }),
      "utf8",
    ).toString("base64url");
    expect(verifyRetryToken(`${forgedBody}.${sig}`)).toBeNull();
  });

  it("rejects a token with a tampered signature", () => {
    const token = signRetryToken({ postId: "sp_1", targetId: "pt_1" });
    const dot = token.lastIndexOf(".");
    const body = token.slice(0, dot);
    expect(verifyRetryToken(`${body}.deadbeefdeadbeef`)).toBeNull();
  });

  it("rejects an expired token", () => {
    // Negative TTL → exp is already in the past.
    const expired = signRetryToken({ postId: "sp_1", targetId: "pt_1" }, -1000);
    expect(verifyRetryToken(expired)).toBeNull();
  });

  it("rejects a token signed with a DIFFERENT secret", () => {
    const token = signRetryToken({ postId: "sp_1", targetId: "pt_1" });
    process.env.NEXTAUTH_SECRET = "a-totally-different-secret-value-zzzzzzz";
    expect(verifyRetryToken(token)).toBeNull();
  });

  it("rejects malformed / empty / dot-less input", () => {
    expect(verifyRetryToken(null)).toBeNull();
    expect(verifyRetryToken(undefined)).toBeNull();
    expect(verifyRetryToken("")).toBeNull();
    expect(verifyRetryToken("no-dot-here")).toBeNull();
    expect(verifyRetryToken(".onlysig")).toBeNull();
    expect(verifyRetryToken("onlybody.")).toBeNull();
    expect(verifyRetryToken("garbage.garbage")).toBeNull();
  });
});
