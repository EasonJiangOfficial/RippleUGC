/**
 * Slack OAuth callback route tests.
 *
 * Verifies: a valid flow exchanges the code and stores the connection scoped to
 * the SESSION brand; a state whose brandId does NOT match the session brand is
 * rejected with no save (IDOR-safe); unconfigured client creds redirect
 * gracefully (no crash).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const requireBrandSession = vi.fn();
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => requireBrandSession(),
}));

const verifyBrandOAuthState = vi.fn();
vi.mock("@/lib/messaging/oauth-state", () => ({
  verifyBrandOAuthState: (s: string | null) => verifyBrandOAuthState(s),
}));

const exchangeSlackOAuthCode = vi.fn();
vi.mock("@/lib/messaging/slack", () => ({
  exchangeSlackOAuthCode: (...a: unknown[]) => exchangeSlackOAuthCode(...a),
}));

const saveSlackConnection = vi.fn();
vi.mock("@/lib/messaging/connect", () => ({
  saveSlackConnection: (...a: unknown[]) => saveSlackConnection(...a),
}));

import { GET } from "../route";

function callbackReq(params: Record<string, string>): NextRequest {
  const url = new URL("https://app/api/oauth/slack/callback");
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return new NextRequest(url, { method: "GET" });
}

function locationOf(res: NextResponse): string {
  return res.headers.get("location") ?? "";
}

describe("GET /api/oauth/slack/callback", () => {
  beforeEach(() => {
    process.env.NEXTAUTH_URL = "https://app";
    process.env.SLACK_CLIENT_ID = "cid";
    process.env.SLACK_CLIENT_SECRET = "csecret";
    requireBrandSession.mockReset().mockResolvedValue({ brandId: "brand-1", error: null });
    verifyBrandOAuthState.mockReset().mockReturnValue("brand-1");
    exchangeSlackOAuthCode.mockReset().mockResolvedValue({
      botToken: "xoxb-tok",
      teamId: "T1",
      teamName: "Acme",
      botUserId: "B1",
      scope: "chat:write",
    });
    saveSlackConnection.mockReset().mockResolvedValue({ id: "cm-1", campaignId: "c-1" });
  });

  it("exchanges the code and stores the connection scoped to the session brand", async () => {
    const res = await GET(callbackReq({ code: "code-1", state: "valid-state" }));
    expect(exchangeSlackOAuthCode).toHaveBeenCalledWith(
      expect.objectContaining({ code: "code-1", clientId: "cid", clientSecret: "csecret" }),
    );
    expect(saveSlackConnection).toHaveBeenCalledWith(
      expect.objectContaining({ brandId: "brand-1", teamId: "T1", botToken: "xoxb-tok" }),
    );
    expect(locationOf(res)).toContain("slack=connected");
  });

  it("IDOR: a state brandId that mismatches the session brand → no save", async () => {
    // Attacker replays a state minted for a different brand.
    verifyBrandOAuthState.mockReturnValue("other-brand");
    const res = await GET(callbackReq({ code: "code-1", state: "stolen-state" }));
    expect(saveSlackConnection).not.toHaveBeenCalled();
    expect(exchangeSlackOAuthCode).not.toHaveBeenCalled();
    expect(locationOf(res)).toContain("slack=invalid_state");
  });

  it("rejects an unsigned/forged state (verify returns null)", async () => {
    verifyBrandOAuthState.mockReturnValue(null);
    const res = await GET(callbackReq({ code: "code-1", state: "forged" }));
    expect(saveSlackConnection).not.toHaveBeenCalled();
    expect(locationOf(res)).toContain("slack=invalid_state");
  });

  it("returns the brand-auth error for a non-brand caller (403)", async () => {
    requireBrandSession.mockResolvedValue({
      brandId: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    const res = await GET(callbackReq({ code: "code-1", state: "valid-state" }));
    expect(res.status).toBe(403);
    expect(saveSlackConnection).not.toHaveBeenCalled();
  });

  it("redirects gracefully when client creds are unconfigured (no crash)", async () => {
    delete process.env.SLACK_CLIENT_ID;
    const res = await GET(callbackReq({ code: "code-1", state: "valid-state" }));
    expect(locationOf(res)).toContain("slack=not_configured");
    expect(exchangeSlackOAuthCode).not.toHaveBeenCalled();
  });

  it("redirects with exchange_failed when the token exchange throws", async () => {
    exchangeSlackOAuthCode.mockRejectedValue(new Error("invalid_code"));
    const res = await GET(callbackReq({ code: "bad", state: "valid-state" }));
    expect(locationOf(res)).toContain("slack=exchange_failed");
    expect(saveSlackConnection).not.toHaveBeenCalled();
  });

  it("redirects with denied when Slack returns an error param", async () => {
    const res = await GET(callbackReq({ error: "access_denied", state: "valid-state" }));
    expect(locationOf(res)).toContain("slack=denied");
  });
});
