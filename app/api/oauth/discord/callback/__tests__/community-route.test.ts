/**
 * The community branch of GET /api/oauth/discord/callback (community "Inspo
 * channel" install). Real signed states (no oauth-state mock), so tampering is
 * tested against the real HMAC. Discord's token exchange is mocked.
 *
 * Proves: the state must name THIS community AND THIS leader; a forged or
 * re-labelled state saves nothing; read-only and act-as sessions save
 * nothing; the guild bound is the one Discord's GRANT names; it lands on
 * /settings?inspo=<status>, never the brand destination, and never as raw
 * JSON; a community state never reaches the brand branch; and a completed
 * install lifts a channel stop on the live feed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const { requireCommunityLeader, requireBrandSession, guardAdminImpersonation, saveDiscordConnection, httpRequest, db, enqueueTrendDelivery } =
  vi.hoisted(() => ({
    requireCommunityLeader: vi.fn(),
    requireBrandSession: vi.fn(),
    guardAdminImpersonation: vi.fn(),
    saveDiscordConnection: vi.fn(),
    httpRequest: vi.fn(),
    db: {
      discordTrendingFeedConfig: { findUnique: vi.fn(), update: vi.fn() },
      discordTrendDelivery: { findMany: vi.fn(), updateMany: vi.fn() },
    },
    enqueueTrendDelivery: vi.fn(),
  }));
vi.mock("@/lib/community/auth", () => ({ requireCommunityLeader }));
vi.mock("@/lib/brand-auth", () => ({ requireBrandSession }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation }));
vi.mock("@/lib/messaging/connect", () => ({ saveDiscordConnection }));
vi.mock("@/lib/messaging/http", () => ({ httpRequest, MessagingApiError: class extends Error {} }));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/queue", () => ({ enqueueTrendDelivery }));

import { GET } from "../route";
import { createBrandOAuthState } from "@/lib/messaging/oauth-state";

const COMMUNITY = "community-1";
const GUILD = "800000000000000001";

function communityState(communityId = COMMUNITY, userId = "leader-1"): string {
  return createBrandOAuthState(communityId, { kind: "community", userId });
}

function callback(params: Record<string, string>, cookie?: string): NextRequest {
  const url = new URL("https://app/api/oauth/discord/callback");
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return new NextRequest(url, { method: "GET", ...(cookie ? { headers: { cookie } } : {}) });
}

/** Where the redirect lands (path + query; the origin is appUrl()'s business). */
const location = (res: NextResponse) => {
  const url = new URL(res.headers.get("location") ?? "https://invalid.example");
  return `${url.pathname}${url.search}`;
};

beforeEach(() => {
  vi.clearAllMocks();
  process.env.NEXTAUTH_URL = "https://app";
  process.env.NEXTAUTH_SECRET = "test-secret";
  process.env.DISCORD_BOT_TOKEN = "static-bot-token";
  process.env.DISCORD_CLIENT_ID = "cid";
  process.env.DISCORD_CLIENT_SECRET = "csecret";
  requireCommunityLeader.mockResolvedValue({ userId: "leader-1", communityId: COMMUNITY, teamRole: "OWNER", error: null });
  guardAdminImpersonation.mockResolvedValue(null);
  saveDiscordConnection.mockResolvedValue({ id: "cm-1", campaignId: "c-1" });
  httpRequest.mockResolvedValue({ guild: { id: GUILD, name: "Crew HQ" } });
  db.discordTrendingFeedConfig.findUnique.mockResolvedValue(null);
  db.discordTrendDelivery.findMany.mockResolvedValue([]);
});
afterEach(() => {
  delete process.env.NEXTAUTH_SECRET;
  delete process.env.DISCORD_BOT_TOKEN;
});

describe("community install callback", () => {
  it("binds the GRANTED guild to the leader's community and lands on /settings?inspo=connected", async () => {
    const res = await GET(callback({ code: "c1", guild_id: GUILD, state: communityState() }));
    expect(location(res)).toBe("/settings?inspo=connected");
    expect(saveDiscordConnection).toHaveBeenCalledWith({
      brandId: COMMUNITY,
      guildId: GUILD,
      guildName: "Crew HQ",
      botToken: "static-bot-token",
    });
    // The brand branch never ran.
    expect(requireBrandSession).not.toHaveBeenCalled();
  });

  it("refuses a state minted for ANOTHER community", async () => {
    const res = await GET(callback({ code: "c1", guild_id: GUILD, state: communityState("community-2") }));
    expect(location(res)).toBe("/settings?inspo=invalid_state");
    expect(saveDiscordConnection).not.toHaveBeenCalled();
  });

  it("refuses a state minted for ANOTHER user of the same community (a second leader seat)", async () => {
    const res = await GET(callback({ code: "c1", guild_id: GUILD, state: communityState(COMMUNITY, "leader-2") }));
    expect(location(res)).toBe("/settings?inspo=invalid_state");
    expect(saveDiscordConnection).not.toHaveBeenCalled();
  });

  it("refuses a tampered state, and a brand state re-labelled as a community one", async () => {
    const [body, sig] = communityState().split(".");
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    const forgedBody = Buffer.from(JSON.stringify({ ...payload, u: "leader-1", b: COMMUNITY, n: "x" }), "utf8").toString("base64url");
    const brand = createBrandOAuthState(COMMUNITY).split(".");
    const brandPayload = JSON.parse(Buffer.from(brand[0], "base64url").toString("utf8"));
    const relabelled = `${Buffer.from(JSON.stringify({ ...brandPayload, k: "community", u: "leader-1" }), "utf8").toString("base64url")}.${brand[1]}`;

    for (const state of [`${forgedBody}.${sig}`, relabelled]) {
      const res = await GET(callback({ code: "c1", guild_id: GUILD, state }));
      expect(location(res)).toBe("/settings?inspo=invalid_state");
    }
    expect(saveDiscordConnection).not.toHaveBeenCalled();
  });

  it("a non-leader (or lapsed) session lands on inspo=invalid_state, never raw JSON, and nothing is saved", async () => {
    for (const status of [401, 403] as const) {
      const refusal = NextResponse.json({ error: "nope" }, { status });
      requireCommunityLeader.mockResolvedValue({ userId: null, communityId: null, error: refusal });
      const res = await GET(callback({ code: "c1", guild_id: GUILD, state: communityState() }));
      expect(location(res)).toBe("/settings?inspo=invalid_state");
    }
    expect(saveDiscordConnection).not.toHaveBeenCalled();
  });

  it("a completed install lifts a channel stop on the live feed and re-queues what it refused", async () => {
    db.discordTrendingFeedConfig.findUnique.mockResolvedValue({ id: "feed-1", enabled: true, blockedAt: new Date() });
    db.discordTrendDelivery.findMany.mockResolvedValue([{ id: "d1" }]);
    const res = await GET(callback({ code: "c1", guild_id: GUILD, state: communityState() }));
    expect(location(res)).toBe("/settings?inspo=connected");
    expect(db.discordTrendingFeedConfig.update).toHaveBeenCalledWith({
      where: { id: "feed-1" },
      data: { blockedAt: null, blockedReason: null, blockedCode: null },
    });
    expect(db.discordTrendDelivery.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["d1"] } },
      data: { status: "RETRYABLE", nextAttemptAt: null },
    });
    expect(enqueueTrendDelivery).toHaveBeenCalledWith("d1", { force: true });
  });

  it("leaves a switched-off feed (a new server switches it off) and a refused install alone", async () => {
    db.discordTrendingFeedConfig.findUnique.mockResolvedValue({ id: "feed-1", enabled: false, blockedAt: new Date() });
    await GET(callback({ code: "c1", guild_id: GUILD, state: communityState() }));
    db.discordTrendingFeedConfig.findUnique.mockResolvedValue({ id: "feed-1", enabled: true, blockedAt: new Date() });
    await GET(callback({ code: "c1", guild_id: "800000000000000999", state: communityState() })); // guild_mismatch
    expect(db.discordTrendingFeedConfig.update).not.toHaveBeenCalled();
  });

  it("a read-only preview or an admin act-as saves nothing", async () => {
    const preview = await GET(callback({ code: "c1", guild_id: GUILD, state: communityState() }, "rc_preview_role=x"));
    expect(location(preview)).toBe("/settings?inspo=read_only");

    guardAdminImpersonation.mockResolvedValue(NextResponse.json({ error: "act-as" }, { status: 403 }));
    const actAs = await GET(callback({ code: "c1", guild_id: GUILD, state: communityState() }));
    expect(location(actAs)).toBe("/settings?inspo=read_only");
    expect(saveDiscordConnection).not.toHaveBeenCalled();
  });

  it("refuses when the guild_id on the URL disagrees with the grant (the URL is user-typed)", async () => {
    const res = await GET(callback({ code: "c1", guild_id: "800000000000000999", state: communityState() }));
    expect(location(res)).toBe("/settings?inspo=guild_mismatch");
    expect(saveDiscordConnection).not.toHaveBeenCalled();
  });

  it("Discord's own denial lands as inspo=denied", async () => {
    const res = await GET(callback({ error: "access_denied", state: communityState() }));
    expect(location(res)).toBe("/settings?inspo=denied");
  });

  it("a server another org already holds lands as inspo=guild_taken", async () => {
    saveDiscordConnection.mockRejectedValue(Object.assign(new Error("dup"), { code: "P2002" }));
    const res = await GET(callback({ code: "c1", guild_id: GUILD, state: communityState() }));
    expect(location(res)).toBe("/settings?inspo=guild_taken");
  });
});
