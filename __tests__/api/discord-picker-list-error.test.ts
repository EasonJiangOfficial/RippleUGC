/**
 * Discord channel pickers never hide a failed listing behind an empty list
 * (owner 2026-10-22: "It doesn't show the channel."), and the live env bot
 * token never leaks into a SLACK call.
 *
 * - alert-routing + wins-channel GET: a 401 from Discord is
 *   listError "unauthorized", still connected.
 * - available-channels: DISCORD uses the env token; SLACK still decrypts its
 *   own per-workspace slackBotToken even while DISCORD_BOT_TOKEN is set.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const store = vi.hoisted(() => ({ connection: null as any }));
const discordFetch = vi.hoisted(() => vi.fn());
const slackFetch = vi.hoisted(() => vi.fn());

vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: vi.fn(async () => ({
    userId: "brand-1",
    brandId: "brand-1",
    teamRole: "OWNER",
    error: null,
  })),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { campaignMessaging: { findFirst: vi.fn(async () => store.connection) } },
}));
vi.mock("@/lib/encrypt", () => ({ decrypt: (v: string) => `plain:${v}` }));
vi.mock("@/lib/messaging/discord", () => ({
  fetchChannels: (...a: unknown[]) => discordFetch(...a),
}));
vi.mock("@/lib/messaging/slack", () => ({
  fetchChannels: (...a: unknown[]) => slackFetch(...a),
}));

import { GET as alertRoutingGET } from "@/app/api/brand/messaging/discord/alert-routing/route";
import { GET as winsChannelGET } from "@/app/api/brand/messaging/discord/wins-channel/route";
import { GET as availableChannelsGET } from "@/app/api/brand/messaging/[platform]/available-channels/route";

const unauthorized = () =>
  Object.assign(new Error("responded 401 Unauthorized"), {
    name: "MessagingApiError",
    status: 401,
  });

beforeEach(() => {
  vi.stubEnv("DISCORD_BOT_TOKEN", "live-env-token");
  store.connection = {
    id: "conn-1",
    guildId: "guild-1",
    botAccessToken: "stale-copy",
    slackBotToken: "slack-cipher",
    winsChannelId: "wins-1",
    winsChannelName: "wins",
    alertRouting: null,
  };
  discordFetch.mockReset();
  slackFetch.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("picker GET routes report a failed listing", () => {
  it.each([
    ["alert-routing", alertRoutingGET],
    ["wins-channel", winsChannelGET],
  ])("%s: a 401 is listError unauthorized, still connected", async (_name, GET) => {
    discordFetch.mockRejectedValue(unauthorized());
    const json = await (await GET()).json();
    expect(json).toMatchObject({
      connected: true,
      channels: [],
      listError: "unauthorized",
      winsChannelId: "wins-1",
    });
  });

  it("alert-routing: lists with the live env token, not the stale copy", async () => {
    discordFetch.mockResolvedValue([{ id: "c1", name: "general" }]);
    const json = await (await alertRoutingGET()).json();
    expect(discordFetch).toHaveBeenCalledWith("live-env-token", "guild-1");
    expect(json.listError).toBeUndefined();
  });
});

describe("available-channels: Slack is untouched by the Discord env token", () => {
  const ctx = (platform: string) => ({ params: Promise.resolve({ platform }) });
  const req = () => new NextRequest("http://localhost/api/brand/messaging/x/available-channels");

  it("SLACK still decrypts its own slackBotToken while DISCORD_BOT_TOKEN is set", async () => {
    slackFetch.mockResolvedValue([{ id: "s1", name: "general" }]);
    const res = await availableChannelsGET(req(), ctx("slack"));
    expect(res.status).toBe(200);
    expect(slackFetch).toHaveBeenCalledWith("plain:slack-cipher");
    expect(discordFetch).not.toHaveBeenCalled();
  });

  it("DISCORD uses the live env token", async () => {
    discordFetch.mockResolvedValue([]);
    await availableChannelsGET(req(), ctx("discord"));
    expect(discordFetch).toHaveBeenCalledWith("live-env-token", "guild-1");
  });
});
