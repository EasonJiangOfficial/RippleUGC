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
  // The community install shares this callback; every state here is a brand one.
  oauthStateKind: () => "brand",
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
    // Discord's bot-authorization token response: the `guild` object IS the
    // grant's statement about which server the bot was installed into, and the
    // only thing this route will bind. See ../route.ts.
    httpRequest
      .mockReset()
      .mockResolvedValue({ guild: { id: "g-9", name: "My Guild" } });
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

  it("connects with a null name when the grant names the guild but not its name", async () => {
    // The NAME is cosmetic and may legitimately be absent; the ID is the
    // authorisation fact and is never optional. Only the latter can refuse.
    httpRequest.mockResolvedValue({ guild: { id: "g-9" } });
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

// ═══════════════════════════════════════════════════════════════════════════
/**
 * ⛔ CROSS-TENANT GUILD TAKEOVER.
 *
 * `guild_id` is a RAW QUERY PARAMETER on a URL the browser follows — the
 * attacker's own browser. Editing it costs nothing. The only statement about
 * which guild the install actually happened in that the attacker cannot forge
 * is Discord's OWN token-exchange response, which carries a `guild` object for
 * a `scope=bot` grant. So that response — and nothing else — names the guild
 * we may bind.
 *
 * FAIL CLOSED. Binding a guild is an authorisation decision: it decides whose
 * private creator channels this org may address. When the verification cannot
 * be performed we refuse, because the alternative ("it is probably fine")
 * hands one user another user's server. That is the OPPOSITE rule to
 * lib/discord/creator-join-gate.ts, which fails OPEN — that gate protects a
 * user from OUR outage, this one protects a user from ANOTHER USER.
 */
describe("⛔ the bound guild comes from Discord's grant, never from the query string", () => {
  it("REFUSES when the code exchange cannot be performed (verification unavailable)", async () => {
    httpRequest.mockRejectedValue(new Error("discord unreachable"));
    const res = await GET(callbackReq({ code: "c1", guild_id: "g-9", state: "valid" }));
    expect(saveDiscordConnection).not.toHaveBeenCalled();
    expect(locationOf(res)).toContain("discord=unverified_guild");
  });

  it("REFUSES when the grant names no guild at all (bot scope missing)", async () => {
    httpRequest.mockResolvedValue({ access_token: "a", scope: "identify" });
    const res = await GET(callbackReq({ code: "c1", guild_id: "g-9", state: "valid" }));
    expect(saveDiscordConnection).not.toHaveBeenCalled();
    expect(locationOf(res)).toContain("discord=unverified_guild");
  });

  it("REFUSES a callback with no code — there is nothing to verify with", async () => {
    const res = await GET(callbackReq({ guild_id: "g-9", state: "valid" }));
    expect(saveDiscordConnection).not.toHaveBeenCalled();
    expect(locationOf(res)).toContain("discord=unverified_guild");
  });

  it("*** every persisted field comes from the GRANT, via ONE Discord call ***", async () => {
    // The guild id AND its name are read out of the token-exchange response.
    // There is no second `GET /guilds/{id}` any more — that call's failure used
    // to be swallowed, and deleting it removes the catch rather than narrowing
    // it. One call, one source of truth, nothing to fall back to.
    httpRequest.mockResolvedValue({
      access_token: "a",
      scope: "bot applications.commands",
      guild: { id: "g-9", name: "Granted Guild" },
    });
    await GET(callbackReq({ code: "c1", guild_id: "g-9", state: "valid" }));

    expect(httpRequest).toHaveBeenCalledTimes(1);
    expect(String(httpRequest.mock.calls[0][0])).toContain("/oauth2/token");
    expect(saveDiscordConnection).toHaveBeenCalledWith(
      expect.objectContaining({ guildId: "g-9", guildName: "Granted Guild" }),
    );
  });

  it("REFUSES when the grant's guild disagrees with the query string", async () => {
    httpRequest.mockResolvedValue({
      guild: { id: "g-attacker", name: "Throwaway" },
    });
    const res = await GET(callbackReq({ code: "c1", guild_id: "g-victim", state: "valid" }));
    expect(saveDiscordConnection).not.toHaveBeenCalled();
    expect(locationOf(res)).toContain("discord=guild_mismatch");
  });

  it("REFUSES when the guild is already bound to ANOTHER org (DB unique index)", async () => {
    httpRequest.mockResolvedValue({ guild: { id: "g-9", name: "Taken" } });
    saveDiscordConnection.mockRejectedValue(
      Object.assign(new Error("Unique constraint failed"), {
        code: "P2002",
        meta: { target: ["guildId"] },
      }),
    );
    const res = await GET(callbackReq({ code: "c1", guild_id: "g-9", state: "valid" }));
    expect(locationOf(res)).toContain("discord=guild_taken");
  });

  it("REFUSES when the client credentials needed to verify are absent", async () => {
    delete process.env.DISCORD_CLIENT_ID;
    delete process.env.DISCORD_APP_ID;
    const res = await GET(callbackReq({ code: "c1", guild_id: "g-9", state: "valid" }));
    expect(saveDiscordConnection).not.toHaveBeenCalled();
    expect(locationOf(res)).toContain("discord=not_configured");
  });
});
});
