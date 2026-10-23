/**
 * GET/PUT /api/admin/discord-trending-feed — the admin-only management
 * surface for the PLATFORM's own Discord trending-drops feed
 * (`DiscordTrendingFeedConfig.brandId === null`). Sibling of
 * app/api/brand/messaging/discord/trending-feed/route.ts, but scoped to the
 * one platform row and credentialed from env (DISCORD_BOT_TOKEN /
 * DISCORD_COMMUNITY_GUILD_ID via getDiscordMembershipConfig) instead of a
 * decrypted CampaignMessaging.botAccessToken.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireAdmin = vi.fn();
vi.mock("@/lib/admin-auth", () => ({ requireAdmin: () => requireAdmin() }));

const getDiscordMembershipConfig = vi.fn();
vi.mock("@/lib/discord/community-config", () => ({
  getDiscordMembershipConfig: () => getDiscordMembershipConfig(),
}));

const findFirstConfig = vi.fn();
const updateConfig = vi.fn();
const createConfig = vi.fn();
const countDelivery = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    discordTrendingFeedConfig: {
      findFirst: (...a: unknown[]) => findFirstConfig(...a),
      update: (...a: unknown[]) => updateConfig(...a),
      create: (...a: unknown[]) => createConfig(...a),
    },
    discordTrendDelivery: {
      count: (...a: unknown[]) => countDelivery(...a),
    },
  },
}));

const fetchChannels = vi.fn();
vi.mock("@/lib/messaging/discord", () => ({ fetchChannels: (...a: unknown[]) => fetchChannels(...a) }));

import { GET, PUT } from "@/app/api/admin/discord-trending-feed/route";

function putReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin/discord-trending-feed", {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireAdmin.mockResolvedValue({ userId: "admin1", error: null });
  getDiscordMembershipConfig.mockReturnValue({
    configured: true,
    value: { botToken: "platform-token", guildId: "guild-platform" },
  });
  findFirstConfig.mockResolvedValue(null);
  fetchChannels.mockResolvedValue([{ id: "chan1", name: "general" }]);
  countDelivery.mockResolvedValue(0);
});

describe("GET", () => {
  it("refuses a non-admin (propagates requireAdmin's error)", async () => {
    const err = new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 });
    requireAdmin.mockResolvedValue({ userId: null, error: err });
    const res = await GET();
    expect(res).toBe(err as unknown as Response);
  });

  it("connected: false with missingEnvVars when the platform bot isn't configured", async () => {
    getDiscordMembershipConfig.mockReturnValue({
      configured: false,
      missing: ["DISCORD_BOT_TOKEN", "DISCORD_COMMUNITY_GUILD_ID"],
    });
    const res = await GET();
    const json = await res.json();
    expect(json.connected).toBe(false);
    expect(json.channels).toEqual([]);
    expect(json.missingEnvVars).toEqual(["DISCORD_BOT_TOKEN", "DISCORD_COMMUNITY_GUILD_ID"]);
  });

  it("reads the platform (brandId: null) config, not an org-scoped one", async () => {
    await GET();
    expect(findFirstConfig).toHaveBeenCalledWith({ where: { brandId: null } });
  });

  it("lists channels via the env-sourced bot token/guild id when configured", async () => {
    const res = await GET();
    const json = await res.json();
    expect(fetchChannels).toHaveBeenCalledWith("platform-token", "guild-platform");
    expect(json.connected).toBe(true);
    expect(json.channels).toEqual([{ id: "chan1", name: "general" }]);
  });

  it("a 401 on the listing is listError unauthorized, still connected", async () => {
    fetchChannels.mockRejectedValue(
      Object.assign(new Error("responded 401"), { name: "MessagingApiError", status: 401 }),
    );
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const json = await (await GET()).json();
    expect(json).toMatchObject({ connected: true, channels: [], listError: "unauthorized" });
    spy.mockRestore();
  });
});

describe("PUT", () => {
  it("refuses a non-admin", async () => {
    const err = new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 });
    requireAdmin.mockResolvedValue({ userId: null, error: err });
    const res = await PUT(putReq({ channelId: "chan1" }));
    expect(res).toBe(err as unknown as Response);
  });

  it("400s when the platform bot isn't configured, without touching the DB", async () => {
    getDiscordMembershipConfig.mockReturnValue({ configured: false, missing: ["DISCORD_BOT_TOKEN"] });
    const res = await PUT(putReq({ channelId: "chan1" }));
    expect(res.status).toBe(400);
    expect(createConfig).not.toHaveBeenCalled();
  });

  it("rejects an invalid cadence via the shared validator", async () => {
    const res = await PUT(putReq({ channelId: "chan1", cadence: "HOURLY" }));
    expect(res.status).toBe(400);
    expect(createConfig).not.toHaveBeenCalled();
  });

  it("refuses a channel not in the platform guild", async () => {
    fetchChannels.mockResolvedValue([{ id: "chan-other", name: "other" }]);
    const res = await PUT(putReq({ channelId: "chan1" }));
    expect(res.status).toBe(400);
    expect(createConfig).not.toHaveBeenCalled();
  });

  it("creates the platform config (brandId: null) DEFAULTING TO DISABLED when enabled is omitted", async () => {
    createConfig.mockResolvedValue({
      id: "cfg1",
      channelId: "chan1",
      channelName: "general",
      enabled: false,
      cadence: "DAILY",
      maxPerDrop: 3,
      recencyDays: 14,
      blockedAt: null,
      blockedReason: null,
    });
    const res = await PUT(putReq({ channelId: "chan1" }));
    expect(res.status).toBe(200);
    expect(createConfig).toHaveBeenCalledWith({
      data: expect.objectContaining({ brandId: null, channelId: "chan1", enabled: false }),
    });
    const json = await res.json();
    expect(json.config.enabled).toBe(false);
  });

  it("an admin creating a config does NOT implicitly enable it even when explicitly requested off", async () => {
    createConfig.mockResolvedValue({
      id: "cfg1",
      channelId: "chan1",
      channelName: "general",
      enabled: true,
      cadence: "DAILY",
      maxPerDrop: 3,
      recencyDays: 14,
      blockedAt: null,
      blockedReason: null,
    });
    const res = await PUT(putReq({ channelId: "chan1", enabled: true }));
    expect(res.status).toBe(200);
    expect(createConfig).toHaveBeenCalledWith({
      data: expect.objectContaining({ enabled: true }),
    });
  });

  it("409s when the channel already belongs to a different config", async () => {
    const p2002 = Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
    createConfig.mockRejectedValue(p2002);
    const res = await PUT(putReq({ channelId: "chan1" }));
    expect(res.status).toBe(409);
  });

  it("updates the existing platform config rather than creating a second one", async () => {
    findFirstConfig.mockResolvedValue({ id: "existing1" });
    updateConfig.mockResolvedValue({
      id: "existing1",
      channelId: "chan1",
      channelName: "general",
      enabled: true,
      cadence: "WEEKLY",
      maxPerDrop: 5,
      recencyDays: 30,
      blockedAt: null,
      blockedReason: null,
    });
    const res = await PUT(
      putReq({ channelId: "chan1", enabled: true, cadence: "WEEKLY", maxPerDrop: 5, recencyDays: 30 }),
    );
    expect(res.status).toBe(200);
    expect(updateConfig).toHaveBeenCalledWith({
      where: { id: "existing1" },
      data: expect.objectContaining({ cadence: "WEEKLY", maxPerDrop: 5, recencyDays: 30 }),
    });
    expect(createConfig).not.toHaveBeenCalled();
  });
});
