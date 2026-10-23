/**
 * lib/sheets/__tests__/handoff-video-link.test.ts
 *
 * The staff sheet's `video_url` cell must be OPENABLE (staff have no Ripple
 * login) but must NEVER carry a raw signed S3 URL (a bearer credential, into a
 * spreadsheet the owner says is currently world-readable). This pins the
 * stateless capability token that stands in for it: unforgeable, expiring, and
 * — because it shares an HMAC key with `lib/posts/retry-token.ts` — scoped by
 * PAYLOAD SHAPE so a token minted for one purpose can never verify against the
 * other's parser.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  signHandoffVideoToken,
  verifyHandoffVideoToken,
  buildHandoffVideoUrl,
  HANDOFF_VIDEO_TOKEN_TTL_MS,
} from "../handoff-video-link";
import { signRetryToken } from "@/lib/posts/retry-token";

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  process.env.NEXTAUTH_SECRET = "test-secret";
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("signHandoffVideoToken / verifyHandoffVideoToken", () => {
  it("round-trips a freshly minted token", () => {
    const token = signHandoffVideoToken({ postId: "post-1", videoId: "video-1" });
    expect(verifyHandoffVideoToken(token)).toEqual({
      postId: "post-1",
      videoId: "video-1",
    });
  });

  it("rejects a tampered payload — the signature no longer matches", () => {
    const token = signHandoffVideoToken({ postId: "post-1", videoId: "video-1" });
    const [, signature] = token.split(".");
    const forgedPayload = Buffer.from(
      JSON.stringify({ postId: "post-1", videoId: "video-EVIL", exp: Date.now() + 1e9 }),
      "utf8",
    ).toString("base64url");
    expect(verifyHandoffVideoToken(`${forgedPayload}.${signature}`)).toBeNull();
  });

  it("rejects an EXPIRED token", () => {
    const token = signHandoffVideoToken(
      { postId: "post-1", videoId: "video-1" },
      -1,
    );
    expect(verifyHandoffVideoToken(token)).toBeNull();
  });

  it("rejects garbage input without throwing", () => {
    expect(verifyHandoffVideoToken("")).toBeNull();
    expect(verifyHandoffVideoToken(null)).toBeNull();
    expect(verifyHandoffVideoToken(undefined)).toBeNull();
    expect(verifyHandoffVideoToken("not-a-token")).toBeNull();
    expect(verifyHandoffVideoToken("a.b.c")).toBeNull();
  });

  it("defaults to a long TTL — the token is a pointer, not the credential", () => {
    expect(HANDOFF_VIDEO_TOKEN_TTL_MS).toBeGreaterThan(30 * 24 * 60 * 60 * 1000);
  });

  it("⛔ a RETRY token never verifies as a video token — domain separation by payload shape", () => {
    // Both share the NEXTAUTH_SECRET HMAC key. If a retry token (postId,
    // targetId, exp) could verify here, a value that happens to also be a
    // real videoId would let a video link double as a forged retry-publish
    // token, or vice versa.
    const retryToken = signRetryToken({ postId: "post-1", targetId: "target-1" });
    expect(verifyHandoffVideoToken(retryToken)).toBeNull();
  });

  it("throws a clear error at mint time when NEXTAUTH_SECRET is unset", () => {
    delete process.env.NEXTAUTH_SECRET;
    expect(() =>
      signHandoffVideoToken({ postId: "post-1", videoId: "video-1" }),
    ).toThrow(/NEXTAUTH_SECRET/);
  });

  it("treats an unset NEXTAUTH_SECRET at verify time as unverifiable, not a throw", () => {
    const token = signHandoffVideoToken({ postId: "post-1", videoId: "video-1" });
    delete process.env.NEXTAUTH_SECRET;
    expect(verifyHandoffVideoToken(token)).toBeNull();
  });
});

describe("buildHandoffVideoUrl", () => {
  it("builds an absolute URL under /api/posts/handoff-video/, never the storage path", () => {
    const url = buildHandoffVideoUrl({ postId: "post-1", videoId: "video-1" });
    expect(new URL(url).origin).toBe(new URL(process.env.NEXT_PUBLIC_APP_URL ?? process.env.NEXTAUTH_URL ?? "https://www.rippleugc.com").origin);
    expect(new URL(url).pathname).toMatch(/^\/api\/posts\/handoff-video\/.+/);
  });

  it("falls back to the canonical host when no app URL env var is set", () => {
    delete process.env.NEXT_PUBLIC_APP_URL;
    delete process.env.NEXTAUTH_URL;
    const url = buildHandoffVideoUrl({ postId: "post-1", videoId: "video-1" });
    // A worker replica without the URL env vars must still produce an
    // absolute, openable link — see lib/email/app-url.ts's rationale.
    expect(url.startsWith("https://www.rippleugc.com/api/posts/handoff-video/")).toBe(
      true,
    );
  });

  it("prefers NEXT_PUBLIC_APP_URL, then NEXTAUTH_URL, over the fallback", () => {
    delete process.env.NEXT_PUBLIC_APP_URL;
    process.env.NEXTAUTH_URL = "https://staging.rippleugc.com";
    expect(buildHandoffVideoUrl({ postId: "p", videoId: "v" })).toContain(
      "https://staging.rippleugc.com/",
    );
    process.env.NEXT_PUBLIC_APP_URL = "https://app.rippleugc.com";
    expect(buildHandoffVideoUrl({ postId: "p", videoId: "v" })).toContain(
      "https://app.rippleugc.com/",
    );
  });
});
