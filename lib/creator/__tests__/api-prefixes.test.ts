/**
 * Tests for CREATOR_API_PREFIXES / isCreatorApiPath — the middleware allowlist
 * of creator DATA APIs a flagged editor/VA may reach.
 *
 * These pin the two properties the middleware safety contract depends on:
 *   1. Every listed creator namespace (and its children) matches.
 *   2. Nothing OUTSIDE the list matches — especially brand/admin/VA-management
 *      and the deliberately-excluded /api/community, /api/ultra, /api/stripe,
 *      /api/portfolio — and the trailing-slash boundary blocks prefix-spoofs
 *      like /api/users vs /api/user.
 */
import { describe, it, expect } from "vitest";
import { CREATOR_API_PREFIXES, isCreatorApiPath } from "../api-prefixes";

describe("CREATOR_API_PREFIXES — allowlisted namespaces pass", () => {
  it("matches every listed prefix exactly", () => {
    for (const p of CREATOR_API_PREFIXES) {
      expect(isCreatorApiPath(p), `${p} exact`).toBe(true);
    }
  });

  it("matches children of each listed prefix", () => {
    const children = [
      "/api/dashboard/instagram-insights",
      "/api/campaigns/abc123",
      "/api/campaigns/abc/videos",
      "/api/posts/xyz/insights",
      "/api/accounts/acc-1/cookies",
      "/api/finances/post-payment",
      "/api/videos/presign",
      "/api/user/plan",
      "/api/user/enable-creator",
      "/api/creator/payout-account/onboarding",
      "/api/targets/t-1",
      "/api/drive/folders",
      "/api/sapient/scans",
      "/api/tutorial/cleanup",
    ];
    for (const c of children) {
      expect(isCreatorApiPath(c), `${c} child`).toBe(true);
    }
  });
});

describe("CREATOR_API_PREFIXES — unlisted / excluded paths do NOT pass", () => {
  it("rejects brand / admin / VA-management / editor namespaces", () => {
    const denied = [
      "/api/brand/team",
      "/api/admin/impersonate/status",
      "/api/va/today",
      "/api/editor/students",
      "/api/ultra/va-invites", // VA management — explicitly excluded
      "/api/ultra/apply",
    ];
    for (const d of denied) {
      expect(isCreatorApiPath(d), `${d} must be denied`).toBe(false);
    }
  });

  it("rejects the deliberately-excluded creator-adjacent trees", () => {
    const excluded = [
      "/api/community/member/todos", // self-scoped but sibling tree is not — excluded whole
      "/api/community/dashboard",
      "/api/stripe/portal",
      "/api/stripe/checkout",
      "/api/portfolio/mine",
    ];
    for (const e of excluded) {
      expect(isCreatorApiPath(e), `${e} must be denied`).toBe(false);
    }
  });

  it("enforces the trailing-slash boundary (no prefix-spoofing)", () => {
    expect(isCreatorApiPath("/api/users")).toBe(false);
    expect(isCreatorApiPath("/api/user-admin")).toBe(false);
    expect(isCreatorApiPath("/api/accountsx")).toBe(false);
    expect(isCreatorApiPath("/api/campaignszz/leak")).toBe(false);
  });

  it("does not match creator PAGE routes (pages are governed separately)", () => {
    // These are page prefixes, not /api/*; the API allowlist must not claim them.
    expect(isCreatorApiPath("/dashboard")).toBe(false);
    expect(isCreatorApiPath("/campaigns/abc")).toBe(false);
  });
});
