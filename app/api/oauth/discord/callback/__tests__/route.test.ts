/**
 * Discord OAuth callback route tests.
 *
 * Verifies: a valid bot-install callback captures the guild and stores the
 * connection scoped to the SESSION brand with the static DISCORD_BOT_TOKEN; a
 * state brandId mismatch is rejected with no save (IDOR-safe); a missing
 * DISCORD_BOT_TOKEN redirects gracefully (no crash).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const requireBrandSession = vi.fn();
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => requireBrandSession(),
}));

const verifyBrandOAuthState = vi.fn();
vi.mock("@/lib/messaging/oauth-state", () => ({
  verifyBrandOAuthState: (s: string | null) => verifyBrandOAuthState(s),
}));

const saveDiscordConnection = vi.fn();
vi.mock("@/lib/messaging/connect", () => ({
  saveDiscordConnection: (...a: unknown[]) => saveDiscordConnection(...a),
}));

// httpRequest is mocked so the (best-effort) guild-name lookup + code exchange
// don't hit the network.
const httpRequest = vi.fn();
vi.mock("@/lib/messaging/http", () => ({
  httpRequest: (...a: unknown[]) => httpRequest(...a),
  MessagingApiError: class extends Error {},
}));

import { GET } from "../route";

function callbackReq(params: Record<string, string>): NextRequest {
  const url = new URL("https://app/api/oauth/discord/callback");
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return new NextRequest(url, { method: "GET" });
}

function locationOf(res: NextResponse): string {
  return res.headers.get("location") ?? "";
}

describe("GET /api/oauth/discord/callback", () => {
  beforeEach(() => {
    process.env.NEXTAUTH_URL = "https://app";
    process.env.DISCORD_BOT_TOKEN = "static-bot-token";
    process.env.DISCORD_CLIENT_ID = "cid";
    process.env.DISCORD_CLIENT_SECRET = "csecret";
    requireBrandSession.mockReset().mockResolvedValue({ brandId: "brand-1", error: null });
    verifyBrandOAuthState.mockReset().mockReturnValue("brand-1");
    saveDiscordConnection.mockReset().mockResolvedValue({ id: "cm-1", campaignId: "c-1" });
    httpRequest.mockReset().mockResolvedValue({ name: "My Guild" });
  });
  afterEach(() => {
    delete process.env.DISCORD_BOT_TOKEN;
  });

  it("captures the guild and stores the connection scoped to the session brand", async () => {
    const res = await GET(callbackReq({ code: "c1", guild_id: "g-9", state: "valid" }));
    expect(saveDiscordConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        brandId: "brand-1",
        guildId: "g-9",
        guildName: "My Guild",
        botToken: "static-bot-token",
      }),
    );
    // The OAuth path must OMIT channelId/channelName (tri-state `undefined` =
    // leave a same-guild fallback untouched; saveDiscordConnection itself
    // clears it when the guild changes).
    expect(saveDiscordConnection.mock.calls[0][0]).not.toHaveProperty("channelId");
    expect(saveDiscordConnection.mock.calls[0][0]).not.toHaveProperty("channelName");
    expect(locationOf(res)).toContain("discord=connected");
  });

  it("IDOR: a state brandId mismatch → no save", async () => {
    verifyBrandOAuthState.mockReturnValue("other-brand");
    const res = await GET(callbackReq({ code: "c1", guild_id: "g-9", state: "stolen" }));
    expect(saveDiscordConnection).not.toHaveBeenCalled();
    expect(locationOf(res)).toContain("discord=invalid_state");
  });

  it("rejects a forged state (verify returns null)", async () => {
    verifyBrandOAuthState.mockReturnValue(null);
    const res = await GET(callbackReq({ code: "c1", guild_id: "g-9", state: "forged" }));
    expect(saveDiscordConnection).not.toHaveBeenCalled();
    expect(locationOf(res)).toContain("discord=invalid_state");
  });

  it("redirects no_guild when guild_id is absent", async () => {
    const res = await GET(callbackReq({ code: "c1", state: "valid" }));
    expect(saveDiscordConnection).not.toHaveBeenCalled();
    expect(locationOf(res)).toContain("discord=no_guild");
  });

  it("redirects not_configured when DISCORD_BOT_TOKEN is unset (no crash)", async () => {
    delete process.env.DISCORD_BOT_TOKEN;
    const res = await GET(callbackReq({ code: "c1", guild_id: "g-9", state: "valid" }));
    expect(locationOf(res)).toContain("discord=not_configured");
    expect(saveDiscordConnection).not.toHaveBeenCalled();
  });

  it("still connects when the (best-effort) guild-name lookup fails", async () => {
    httpRequest.mockRejectedValue(new Error("network"));
    const res = await GET(callbackReq({ code: "c1", guild_id: "g-9", state: "valid" }));
    expect(saveDiscordConnection).toHaveBeenCalledWith(
      expect.objectContaining({ guildId: "g-9", guildName: null }),
    );
    expect(locationOf(res)).toContain("discord=connected");
  });

  it("returns the brand-auth error for a non-brand caller (403)", async () => {
    requireBrandSession.mockResolvedValue({
      brandId: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    const res = await GET(callbackReq({ code: "c1", guild_id: "g-9", state: "valid" }));
    expect(res.status).toBe(403);
    expect(saveDiscordConnection).not.toHaveBeenCalled();
  });
});
