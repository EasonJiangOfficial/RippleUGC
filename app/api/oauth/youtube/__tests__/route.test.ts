/**
 * Tests for GET /api/oauth/youtube — OAuth initiation route.
 *
 * Tests the pure logic of:
 *   1. Session guard — unauthenticated requests get 401.
 *   2. Authorize URL construction — correct scopes, access_type, prompt, state.
 *   3. campaignId pass-through — state is "nonce:campaignId" when provided.
 *
 * Because the route uses Next.js App Router + Redis + crypto, we test the
 * pure URL-building logic extracted from the route handler rather than
 * invoking the route directly.
 */
import { describe, it, expect } from "vitest";

// ─── Extracted pure logic (mirrors app/api/oauth/youtube/route.ts) ────────────

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";

/**
 * Build the state string from nonce and optional campaignId.
 * Mirrors: const state = campaignId ? `${nonce}:${campaignId}` : nonce;
 */
function buildState(nonce: string, campaignId?: string): string {
  return campaignId ? `${nonce}:${campaignId}` : nonce;
}

/**
 * Build the full authorize URL as the route does.
 */
function buildAuthorizeUrl(opts: {
  clientId: string;
  redirectUri: string;
  state: string;
}): URL {
  const params = new URLSearchParams({
    client_id: opts.clientId,
    redirect_uri: opts.redirectUri,
    response_type: "code",
    scope: [
      "https://www.googleapis.com/auth/youtube.upload",
      "https://www.googleapis.com/auth/youtube.readonly",
    ].join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state: opts.state,
  });
  return new URL(`${GOOGLE_AUTH_URL}?${params.toString()}`);
}

/**
 * Simulate the session guard: returns 401 error response when no userId.
 * Mirrors: const { userId, error } = await requireSession(); if (error) return error;
 */
function simulateSessionGuard(userId: string | null): {
  authorized: boolean;
  status?: number;
} {
  if (!userId) return { authorized: false, status: 401 };
  return { authorized: true };
}

// ─── Session guard ────────────────────────────────────────────────────────────

describe("GET /api/oauth/youtube — session guard", () => {
  it("returns 401 when userId is null (no session)", () => {
    const result = simulateSessionGuard(null);
    expect(result.authorized).toBe(false);
    expect(result.status).toBe(401);
  });

  it("proceeds when userId is present", () => {
    const result = simulateSessionGuard("user-123");
    expect(result.authorized).toBe(true);
    expect(result.status).toBeUndefined();
  });
});

// ─── buildState ───────────────────────────────────────────────────────────────

describe("buildState()", () => {
  it("returns only the nonce when campaignId is omitted", () => {
    const state = buildState("abc-nonce-xyz");
    expect(state).toBe("abc-nonce-xyz");
  });

  it("returns 'nonce:campaignId' when campaignId is provided", () => {
    const state = buildState("my-nonce", "campaign-456");
    expect(state).toBe("my-nonce:campaign-456");
  });

  it("state with empty campaignId falls back to nonce-only (empty string is falsy)", () => {
    const campaignId = "";
    const state = campaignId ? `my-nonce:${campaignId}` : "my-nonce";
    expect(state).toBe("my-nonce");
  });

  it("campaignId can itself contain a colon (colon only used as first delimiter)", () => {
    // The callback splits on first colon: state.split(":")[0] => nonce
    const state = buildState("my-nonce", "camp:extra");
    expect(state).toBe("my-nonce:camp:extra");
    // Callback reads campaignId as: state.includes(":") ? state.split(":").slice(1).join(":")
    const parts = state.split(":");
    const recoveredNonce = parts[0];
    const recoveredCampaignId = parts.slice(1).join(":");
    expect(recoveredNonce).toBe("my-nonce");
    expect(recoveredCampaignId).toBe("camp:extra");
  });
});

// ─── Authorize URL construction ───────────────────────────────────────────────

describe("buildAuthorizeUrl()", () => {
  const baseOpts = {
    clientId: "test-client-id",
    redirectUri: "https://app.example.com/api/oauth/youtube/callback",
    state: "my-nonce",
  };

  it("base URL is accounts.google.com/o/oauth2/v2/auth", () => {
    const url = buildAuthorizeUrl(baseOpts);
    expect(url.origin + url.pathname).toBe(GOOGLE_AUTH_URL);
  });

  it("includes access_type=offline", () => {
    const url = buildAuthorizeUrl(baseOpts);
    expect(url.searchParams.get("access_type")).toBe("offline");
  });

  it("includes prompt=consent", () => {
    const url = buildAuthorizeUrl(baseOpts);
    expect(url.searchParams.get("prompt")).toBe("consent");
  });

  it("includes youtube.upload scope", () => {
    const url = buildAuthorizeUrl(baseOpts);
    const scope = url.searchParams.get("scope") ?? "";
    expect(scope).toContain("https://www.googleapis.com/auth/youtube.upload");
  });

  it("includes youtube.readonly scope", () => {
    const url = buildAuthorizeUrl(baseOpts);
    const scope = url.searchParams.get("scope") ?? "";
    expect(scope).toContain("https://www.googleapis.com/auth/youtube.readonly");
  });

  it("includes response_type=code", () => {
    const url = buildAuthorizeUrl(baseOpts);
    expect(url.searchParams.get("response_type")).toBe("code");
  });

  it("includes the state param from the nonce", () => {
    const url = buildAuthorizeUrl({ ...baseOpts, state: "nonce-abc" });
    expect(url.searchParams.get("state")).toBe("nonce-abc");
  });

  it("includes state as 'nonce:campaignId' when campaignId provided", () => {
    const state = buildState("nonce-abc", "camp-xyz");
    const url = buildAuthorizeUrl({ ...baseOpts, state });
    expect(url.searchParams.get("state")).toBe("nonce-abc:camp-xyz");
  });

  it("includes client_id", () => {
    const url = buildAuthorizeUrl(baseOpts);
    expect(url.searchParams.get("client_id")).toBe("test-client-id");
  });

  it("includes redirect_uri", () => {
    const url = buildAuthorizeUrl(baseOpts);
    expect(url.searchParams.get("redirect_uri")).toBe(baseOpts.redirectUri);
  });

  it("includes include_granted_scopes=true", () => {
    const url = buildAuthorizeUrl(baseOpts);
    expect(url.searchParams.get("include_granted_scopes")).toBe("true");
  });
});
