/**
 * Route tests: PUT /api/brand/messaging/discord/wins-channel — guild-scoped
 * channel validation.
 *
 * The vulnerability: owning the CampaignMessaging row is not the same as owning
 * the Discord channel the row points at. Before this guard the PUT only
 * type-checked `channelId`, so any brand/community org owner could store a
 * snowflake belonging to ANOTHER tenant's guild; win alerts then went out
 * through Ripple's shared bot into that foreign server (cross-tenant write +
 * content injection). The `wins` sentinel is skipped by the alert-routing
 * route's own raw-channel check, so this route is the only door.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const session = vi.hoisted(() => ({
  brandId: "brand-1" as string | null,
  error: null as null | { status: number },
}));

const store = vi.hoisted(() => ({
  connection: null as any,
  updates: [] as any[],
}));

const discordLib = vi.hoisted(() => ({
  fetchChannels: vi.fn(async (_token: string, _guildId: string) => [
    { id: "own-channel-1", name: "wins" },
  ] as { id: string; name: string }[]),
}));

vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: vi.fn(async () => {
    if (session.error) {
      return { userId: null, brandId: null, teamRole: null, error: session.error };
    }
    return {
      userId: session.brandId,
      brandId: session.brandId,
      teamRole: "OWNER",
      error: null,
    };
  }),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaignMessaging: {
      findFirst: vi.fn(async () => store.connection),
      update: vi.fn(async (args: any) => {
        store.updates.push(args);
        return args;
      }),
    },
  },
}));

vi.mock("@/lib/encrypt", () => ({
  decrypt: (v: string) => `plain:${v}`,
}));

vi.mock("@/lib/messaging/discord", () => ({
  fetchChannels: (...a: any[]) => discordLib.fetchChannels(a[0], a[1]),
}));

import { PUT } from "@/app/api/brand/messaging/discord/wins-channel/route";

const put = (b: unknown) =>
  PUT(
    new NextRequest("http://localhost/api/brand/messaging/discord/wins-channel", {
      method: "PUT",
      body: JSON.stringify(b),
    }),
  );

beforeEach(() => {
  session.brandId = "brand-1";
  session.error = null;
  store.connection = {
    id: "conn-1",
    guildId: "guild-mine",
    botAccessToken: "enc-token",
    winsChannelId: null,
    winsChannelName: null,
  };
  store.updates = [];
  discordLib.fetchChannels.mockReset();
  discordLib.fetchChannels.mockImplementation(async () => [
    { id: "own-channel-1", name: "wins" },
  ]);
});

describe("PUT wins-channel — guild-scoped validation", () => {
  it("rejects a channel id that is not in the caller's own guild (the attack)", async () => {
    // The live env bot token wins when set (resolveDiscordBotToken); unset it
    // so this exercises the row's stored copy.
    vi.stubEnv("DISCORD_BOT_TOKEN", "");
    const res = await put({
      channelId: "victim-guild-channel",
      channelName: "general",
    });

    expect(res.status).toBe(400);
    // The write must never happen.
    expect(store.updates).toHaveLength(0);
    // It was checked against THIS connection's guild, with its own bot token.
    expect(discordLib.fetchChannels).toHaveBeenCalledWith(
      "plain:enc-token",
      "guild-mine",
    );
  });

  it("accepts a channel that really is in the caller's guild", async () => {
    const res = await put({ channelId: "own-channel-1", channelName: "wins" });

    expect(res.status).toBe(200);
    expect(store.updates).toHaveLength(1);
    expect(store.updates[0].data).toEqual({
      winsChannelId: "own-channel-1",
      winsChannelName: "wins",
    });
  });

  it("fails closed (502, no write) when the channel lookup errors", async () => {
    discordLib.fetchChannels.mockRejectedValueOnce(new Error("discord down"));

    const res = await put({ channelId: "own-channel-1" });

    expect(res.status).toBe(502);
    expect(store.updates).toHaveLength(0);
  });

  it("refuses to pin a channel while the connection has no bot token / guild", async () => {
    store.connection.botAccessToken = null;

    const res = await put({ channelId: "own-channel-1" });

    expect(res.status).toBe(400);
    expect(store.updates).toHaveLength(0);
    expect(discordLib.fetchChannels).not.toHaveBeenCalled();
  });

  it("still allows clearing the wins channel with null — no lookup needed", async () => {
    const res = await put({ channelId: null });

    expect(res.status).toBe(200);
    expect(store.updates[0].data).toEqual({
      winsChannelId: null,
      winsChannelName: null,
    });
    expect(discordLib.fetchChannels).not.toHaveBeenCalled();
  });
});

// Undo the blank DISCORD_BOT_TOKEN stub even when an assertion fails.
afterEach(() => {
  vi.unstubAllEnvs();
});
