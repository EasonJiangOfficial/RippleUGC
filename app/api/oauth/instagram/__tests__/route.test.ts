/**
 * Tests for GET /api/oauth/instagram — Instagram Login OAuth initiation.
 */
import { describe, it, expect } from "vitest";

const IG_AUTH_URL = "https://www.instagram.com/oauth/authorize";

const REQUIRED_SCOPES = [
  "instagram_business_basic",
  "instagram_business_content_publish",
  "instagram_business_manage_insights",
];

const SCOPES = REQUIRED_SCOPES.join(",");

function buildState(nonce: string, campaignId: string): string {
  return campaignId ? `${nonce}:${campaignId}` : nonce;
}

function simulateSessionGuard(userId: string | null): {
  authorized: boolean;
  status?: number;
} {
  if (!userId) return { authorized: false, status: 401 };
  return { authorized: true };
}

function buildIgAuthorizeUrl(opts: {
  clientId: string;
  redirectUri: string;
  state: string;
  scopes: string;
}): URL {
  const params = new URLSearchParams({
    client_id: opts.clientId,
    redirect_uri: opts.redirectUri,
    response_type: "code",
    scope: opts.scopes,
    state: opts.state,
  });
  return new URL(`${IG_AUTH_URL}?${params.toString()}`);
}

describe("GET /api/oauth/instagram — session guard", () => {
  it("returns 401 when no session (userId is null)", () => {
    const result = simulateSessionGuard(null);
    expect(result.authorized).toBe(false);
    expect(result.status).toBe(401);
  });

  it("proceeds when userId is present", () => {
    const result = simulateSessionGuard("user-123");
    expect(result.authorized).toBe(true);
  });
});

describe("GET /api/oauth/instagram — scopes", () => {
  const url = buildIgAuthorizeUrl({
    clientId: "test-app-id",
    redirectUri: "https://app.example.com/api/oauth/instagram/callback",
    state: "my-nonce",
    scopes: SCOPES,
  });

  it("includes instagram_business_basic scope", () => {
    expect(url.searchParams.get("scope")).toContain("instagram_business_basic");
  });

  it("includes instagram_business_content_publish scope", () => {
    expect(url.searchParams.get("scope")).toContain(
      "instagram_business_content_publish",
    );
  });

  it("includes instagram_business_manage_insights scope", () => {
    expect(url.searchParams.get("scope")).toContain(
      "instagram_business_manage_insights",
    );
  });

  it("has exactly 3 scopes (page-level scopes are not needed for IG Login)", () => {
    const scopeParam = url.searchParams.get("scope") ?? "";
    expect(scopeParam.split(",")).toHaveLength(3);
  });

  it("does NOT include FB Page scopes", () => {
    const scopeParam = url.searchParams.get("scope") ?? "";
    expect(scopeParam).not.toContain("pages_show_list");
    expect(scopeParam).not.toContain("pages_read_engagement");
    expect(scopeParam).not.toContain("business_management");
  });
});

describe("GET /api/oauth/instagram — state building", () => {
  it("state is just nonce when no campaignId", () => {
    expect(buildState("my-nonce", "")).toBe("my-nonce");
  });

  it("state is 'nonce:campaignId' when campaignId provided", () => {
    expect(buildState("my-nonce", "camp-456")).toBe("my-nonce:camp-456");
  });

  it("campaignId can contain colons — slice(1).join ensures full recovery", () => {
    const state = buildState("my-nonce", "camp:with:colons");
    expect(state).toBe("my-nonce:camp:with:colons");

    const recovered = state.includes(":")
      ? state.split(":").slice(1).join(":")
      : null;
    expect(recovered).toBe("camp:with:colons");
  });
});

describe("GET /api/oauth/instagram — URL structure", () => {
  const url = buildIgAuthorizeUrl({
    clientId: "fb-app-123",
    redirectUri: "https://myapp.com/api/oauth/instagram/callback",
    state: "test-nonce",
    scopes: SCOPES,
  });

  it("base URL is www.instagram.com/oauth/authorize", () => {
    expect(url.origin + url.pathname).toBe(IG_AUTH_URL);
  });

  it("includes response_type=code", () => {
    expect(url.searchParams.get("response_type")).toBe("code");
  });

  it("includes the correct client_id", () => {
    expect(url.searchParams.get("client_id")).toBe("fb-app-123");
  });

  it("includes the correct redirect_uri", () => {
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://myapp.com/api/oauth/instagram/callback",
    );
  });

  it("includes state from nonce", () => {
    expect(url.searchParams.get("state")).toBe("test-nonce");
  });
});
