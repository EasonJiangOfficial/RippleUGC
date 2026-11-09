import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const { leader, adminGuard, resolveConnection, readGuildChannels, rateLimit, findFirst, updateMany } = vi.hoisted(() => ({
  leader: vi.fn(),
  adminGuard: vi.fn(),
  resolveConnection: vi.fn(),
  readGuildChannels: vi.fn(),
  rateLimit: vi.fn(),
  findFirst: vi.fn(),
  updateMany: vi.fn(),
}));

vi.mock("@/lib/community/auth", () => ({ requireCommunityLeader: leader }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: adminGuard }));
vi.mock("@/lib/community/discord-digest", () => ({ resolveOrgDiscordConnection: resolveConnection }));
vi.mock("@/lib/community/inspo-channel", () => ({ readGuildChannels }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: rateLimit }));
vi.mock("@/lib/prisma", () => ({ prisma: { campaignMessaging: { findFirst, updateMany } } }));

import { GET, PUT } from "../route";
import { DISCORD_LEADERBOARD_PERMISSIONS } from "@/lib/community/inspo-install";
import { READ_ONLY_PREVIEW_COOKIES } from "@/lib/community/clear-preview-cookies";

const COMMUNITY = "community-1";
const GUILD = "10001";
const CHANNEL = "20001";
const FOREIGN_CHANNEL = "90001";
const token = "test-token";
const connection = { messagingId: "messaging-1", botToken: token, guildId: GUILD, isCommunity: true };
const visibility = { showMemberCommunityAnalytics: true, hiddenMemberBlocks: [] };
const baseRow = {
  id: connection.messagingId,
  guildId: GUILD,
  guildName: "Coaching",
  updatedAt: new Date("2026-11-09T12:00:00Z"),
  leaderboardChannelId: null,
  leaderboardChannelName: null,
  leaderboardGuildId: null,
  leaderboardConfiguredAt: null,
  leaderboardDeliveryState: null,
  leaderboardAttemptedAt: null,
  leaderboardLastSentAt: null,
  campaign: { user: visibility },
};
const scheduled = {
  ...baseRow,
  leaderboardChannelId: CHANNEL,
  leaderboardChannelName: "ranks",
  leaderboardGuildId: GUILD,
  leaderboardConfiguredAt: new Date("2026-11-08T12:00:00Z"),
};

const request = (body: object, cookie?: string) => new NextRequest("http://localhost/api/community/discord-leaderboard", {
  method: "PUT",
  body: JSON.stringify(body),
  headers: cookie ? { cookie } : {},
});

async function revision() {
  const response = await GET();
  const view = await response.json();
  return view.revision;
}

beforeEach(() => {
  vi.resetAllMocks();
  leader.mockResolvedValue({ error: null, communityId: COMMUNITY });
  adminGuard.mockResolvedValue(null);
  resolveConnection.mockResolvedValue(connection);
  readGuildChannels.mockResolvedValue({ access: "ok", channels: [{ id: CHANNEL, name: "ranks", canPost: true }], grantOk: true });
  rateLimit.mockResolvedValue({ allowed: true });
  findFirst.mockResolvedValue(baseRow);
  updateMany.mockResolvedValue({ count: 1 });
});

describe("community Discord leaderboard settings", () => {
  it("reads only the leader's own live Discord master row and never returns credentials", async () => {
    const response = await GET();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      connected: true, channelId: null, guildName: "Coaching",
      channels: [{ id: CHANNEL, name: "ranks", canPost: true }], paused: false, needsReconnect: false,
    });
    expect(JSON.stringify(body)).not.toContain(token);
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: connection.messagingId,
        guildId: GUILD,
        platform: "DISCORD",
        campaign: expect.objectContaining({ brandId: COMMUNITY, userId: COMMUNITY, archivedAt: null }),
      }),
    }));
    const attachFiles = BigInt(1) << BigInt(15);
    expect(DISCORD_LEADERBOARD_PERMISSIONS & attachFiles).toBe(attachFiles);
    expect(readGuildChannels).toHaveBeenCalledWith(token, GUILD, DISCORD_LEADERBOARD_PERMISSIONS);
  });

  it("returns disconnected and refuses saves without a live connection", async () => {
    resolveConnection.mockResolvedValue(null);
    expect(await (await GET()).json()).toEqual({ connected: false });
    const response = await PUT(request({ channelId: CHANNEL, revision: "a".repeat(64) }));
    expect(response.status).toBe(409);
    expect(readGuildChannels).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("does not expose a saved destination when the guild changed", async () => {
    findFirst.mockResolvedValue({ ...scheduled, leaderboardGuildId: "91001" });
    expect(await (await GET()).json()).toMatchObject({
      connected: true, channelId: null, channelName: null, deliveryStatus: null,
    });
  });

  it("uses the community leader guard for both methods", async () => {
    leader.mockResolvedValue({ error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) });
    expect((await GET()).status).toBe(403);
    expect((await PUT(request({}))).status).toBe(403);
    expect(resolveConnection).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
  });

  it.each(READ_ONLY_PREVIEW_COOKIES)("blocks preview cookie %s before any reads or writes", async (cookie) => {
    expect((await PUT(request({}, `${cookie}=preview`))).status).toBe(403);
    expect(resolveConnection).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("blocks admin act-as writes", async () => {
    adminGuard.mockResolvedValue(NextResponse.json({ error: "Read-only" }, { status: 403 }));
    expect((await PUT(request({}))).status).toBe(403);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("limits Discord calls across reads and saves per community", async () => {
    const rev = await revision();
    rateLimit.mockResolvedValue({ allowed: false, retryAfterSec: 37 });
    readGuildChannels.mockClear();
    for (const response of [await GET(), await PUT(request({ channelId: CHANNEL, revision: rev }))]) {
      expect(response.status).toBe(429);
      expect(response.headers.get("Retry-After")).toBe("37");
    }
    expect(rateLimit).toHaveBeenCalledWith(`community-discord-leaderboard:${COMMUNITY}`, expect.anything());
    expect(readGuildChannels).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("rejects a foreign channel even if the client supplies a server and channel name", async () => {
    const response = await PUT(request({
      channelId: FOREIGN_CHANNEL, revision: await revision(), guildId: "90002", channelName: "spoof",
    }));
    expect(response.status).toBe(400);
    expect(readGuildChannels).toHaveBeenLastCalledWith(token, GUILD, DISCORD_LEADERBOARD_PERMISSIONS);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("requires reconnect when the server grant cannot attach images, while allowing turn-off", async () => {
    findFirst.mockResolvedValue(scheduled);
    readGuildChannels.mockResolvedValue({
      access: "ok", channels: [{ id: CHANNEL, name: "ranks", canPost: false }], grantOk: false,
    });
    const view = await (await GET()).json();
    expect(view).toMatchObject({ needsReconnect: true, channels: [{ id: CHANNEL, canPost: false }] });

    const refused = await PUT(request({ channelId: CHANNEL, revision: view.revision }));
    expect(refused.status).toBe(422);
    expect((await refused.json()).error).toContain("Reconnect Discord");
    expect(updateMany).not.toHaveBeenCalled();

    readGuildChannels.mockClear();
    expect((await PUT(request({ channelId: null, revision: view.revision }))).status).toBe(200);
    expect(readGuildChannels).not.toHaveBeenCalled();
  });

  it("recommends channel overrides when the server grant is present but the channel denies access", async () => {
    const rev = await revision();
    readGuildChannels.mockResolvedValue({
      access: "ok", channels: [{ id: CHANNEL, name: "ranks", canPost: false }], grantOk: true,
    });
    const refused = await PUT(request({ channelId: CHANNEL, revision: rev }));
    expect(refused.status).toBe(422);
    expect((await refused.json()).error).toContain("attach files in that channel");
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("fails closed when the bot’s channel permissions cannot be verified", async () => {
    const rev = await revision();
    readGuildChannels.mockResolvedValue({
      access: "ok", channels: [{ id: CHANNEL, name: "ranks", canPost: null }], grantOk: null,
    });
    expect((await PUT(request({ channelId: CHANNEL, revision: rev }))).status).toBe(503);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("offers reconnect when Discord reports the server is unreachable by the bot", async () => {
    readGuildChannels.mockResolvedValue({ access: "lost", channels: [], grantOk: null });
    const view = await (await GET()).json();
    expect(view).toMatchObject({ channels: null, needsReconnect: true });
    expect((await PUT(request({ channelId: CHANNEL, revision: view.revision }))).status).toBe(409);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("saves only verified configuration with the name from Discord and leaves delivery markers intact", async () => {
    const rev = await revision();
    const response = await PUT(request({ channelId: CHANNEL, revision: rev, channelName: "spoof" }));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      channelId: CHANNEL, channelName: "ranks", revision: expect.not.stringContaining(rev),
    });
    expect(updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: connection.messagingId, guildId: GUILD, updatedAt: baseRow.updatedAt,
        leaderboardChannelId: null, leaderboardGuildId: null,
        campaign: expect.objectContaining({
          brandId: COMMUNITY, userId: COMMUNITY, archivedAt: null,
          user: expect.objectContaining({ showMemberCommunityAnalytics: true, hiddenMemberBlocks: { equals: [] } }),
        }),
      }),
      data: {
        leaderboardChannelId: CHANNEL, leaderboardChannelName: "ranks", leaderboardGuildId: GUILD,
        leaderboardConfiguredAt: expect.any(Date), updatedAt: expect.any(Date),
      },
    });
  });

  it("does not defer a scheduled post on an identical retry", async () => {
    findFirst.mockResolvedValue(scheduled);
    const rev = await revision();
    expect((await PUT(request({ channelId: CHANNEL, revision: rev }))).status).toBe(200);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("rejects stale drafts and changes made during Discord validation", async () => {
    const rev = await revision();
    const body = { channelId: CHANNEL, revision: rev };
    findFirst.mockResolvedValueOnce(scheduled);
    expect((await PUT(request(body))).status).toBe(409);
    expect(updateMany).not.toHaveBeenCalled();

    updateMany.mockResolvedValueOnce({ count: 0 });
    expect((await PUT(request(body))).status).toBe(409);
    expect(updateMany).toHaveBeenCalledTimes(1);
  });

  it("rejects a save when another live master becomes canonical during Discord validation", async () => {
    const rev = await revision();
    resolveConnection.mockResolvedValueOnce(connection).mockResolvedValueOnce({ ...connection, messagingId: "other-master" });
    expect((await PUT(request({ channelId: CHANNEL, revision: rev }))).status).toBe(409);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it.each([
    { showMemberCommunityAnalytics: false, hiddenMemberBlocks: [] },
    { showMemberCommunityAnalytics: true, hiddenMemberBlocks: ["leaderboard"] },
    { showMemberCommunityAnalytics: true, hiddenMemberBlocks: ["dashboard"] },
  ])("pauses posting when member visibility is hidden and still allows clearing", async (hidden) => {
    findFirst.mockResolvedValue({ ...scheduled, campaign: { user: hidden } });
    const response = await GET();
    const view = await response.json();
    expect(view).toMatchObject({ paused: true, channelId: CHANNEL });
    expect((await PUT(request({ channelId: CHANNEL, revision: view.revision }))).status).toBe(409);
    expect(updateMany).not.toHaveBeenCalled();

    readGuildChannels.mockRejectedValue(new Error("Discord offline"));
    expect(await (await GET()).json()).toMatchObject({ channels: null, channelId: CHANNEL });
    readGuildChannels.mockClear();
    const off = await PUT(request({ channelId: null, revision: view.revision }));
    expect(off.status).toBe(200);
    expect(await off.json()).toMatchObject({ channelId: null });
    expect(readGuildChannels).not.toHaveBeenCalled();
    expect(updateMany.mock.calls[0][0].data).toEqual({
      leaderboardChannelId: null, leaderboardChannelName: null, leaderboardGuildId: null,
      leaderboardConfiguredAt: null, updatedAt: expect.any(Date),
    });
  });

  it("reports delivery for the current destination and ignores attempts before it was configured", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T16:10:00Z"));
    const attemptedAt = new Date(Date.now() - 180_000);
    const lastSentAt = new Date("2026-11-09T16:00:00Z");
    findFirst.mockResolvedValueOnce({
      ...scheduled, leaderboardAttemptedAt: attemptedAt, leaderboardDeliveryState: "SENDING", leaderboardLastSentAt: lastSentAt,
    }).mockResolvedValueOnce({
      ...scheduled, leaderboardAttemptedAt: lastSentAt, leaderboardDeliveryState: "FAILED",
    }).mockResolvedValueOnce({
      ...scheduled, leaderboardAttemptedAt: lastSentAt, leaderboardDeliveryState: "FAILED", leaderboardLastSentAt: lastSentAt,
      leaderboardConfiguredAt: new Date("2026-11-10T16:00:00Z"),
    });
    expect(await (await GET()).json()).toMatchObject({ deliveryStatus: "UNCONFIRMED", lastSentAt: lastSentAt.toISOString() });
    expect(await (await GET()).json()).toMatchObject({ deliveryStatus: "FAILED", lastSentAt: null });
    expect(await (await GET()).json()).toMatchObject({ deliveryStatus: null, lastSentAt: null });
    now.mockRestore();
  });
});
