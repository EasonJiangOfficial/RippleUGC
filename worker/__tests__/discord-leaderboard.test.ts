import { beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  findMany: vi.fn(),
  updateMany: vi.fn(),
  findFirst: vi.fn(),
  load: vi.fn(),
  connection: vi.fn(),
  channel: vi.fn(),
  post: vi.fn(),
  render: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { campaignMessaging: { findMany: mock.findMany, updateMany: mock.updateMany, findFirst: mock.findFirst } },
}));
vi.mock("@/lib/community/discord-digest", () => ({ resolveOrgDiscordConnection: mock.connection }));
vi.mock("@/lib/community/discord-leaderboard-image", () => ({
  loadLeaderboardCommunityLogo: vi.fn().mockResolvedValue(null),
  renderDiscordLeaderboardImage: mock.render,
}));
vi.mock("@/lib/discord/rest", () => ({ fetchChannel: mock.channel, postChannelEmbed: mock.post }));
vi.mock("@/lib/community/discord-leaderboard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/community/discord-leaderboard")>()),
  loadDiscordLeaderboard: mock.load,
}));

import { runDiscordLeaderboards } from "../discord-leaderboard";

const at = (time: string) => new Date(`2026-11-09T${time}Z`);
const tick = (time = "16:00:00") => runDiscordLeaderboards(() => at(time));
const candidate = {
  id: "message-config",
  guildId: "guild",
  leaderboardGuildId: "guild",
  leaderboardChannelId: "channel",
  leaderboardConfiguredAt: at("15:30:00"),
  leaderboardDeliverySlot: null,
  leaderboardDeliveryState: null,
  leaderboardAttemptedAt: null,
  updatedAt: at("15:30:00"),
  campaign: {
    brandId: "community",
    userId: "community",
    brand: { showMemberCommunityAnalytics: true, hiddenMemberBlocks: [], brandLogo: null },
  },
};

beforeEach(() => {
  vi.resetAllMocks();
  mock.findMany.mockResolvedValue([candidate]);
  mock.render.mockResolvedValue(Buffer.from("test-image"));
  mock.connection.mockResolvedValue({ messagingId: candidate.id, guildId: "guild", botToken: "bot", orgName: "Coaching" });
  mock.channel.mockResolvedValue({ ok: true, value: { id: "channel", guild_id: "guild", type: 0 } });
  mock.load.mockResolvedValue([{ creatorId: "creator", name: "Creator", views: 14, posts: 1, instagramUrl: null }]);
  mock.updateMany.mockResolvedValue({ count: 1 });
  mock.findFirst.mockResolvedValue({ id: candidate.id });
  mock.post.mockResolvedValue({ ok: true, value: { id: "discord-id" } });
});

describe("scheduled Discord leaderboard", () => {
  it("only stamps success after a same-guild post and skips a replay of the same slot", async () => {
    await expect(tick()).resolves.toMatchObject({ sent: 1 });
    expect(mock.load).toHaveBeenCalledWith("community", at("16:00:00"));
    expect(mock.post).toHaveBeenCalledWith("bot", "channel", expect.objectContaining({
      fields: [expect.objectContaining({ value: "14 views · 1 post" })],
      image: { url: "attachment://creator-leaderboard.png" },
    }), expect.stringMatching(/^[a-z0-9]{25}$/), {
      file: { filename: "creator-leaderboard.png", bytes: Buffer.from("test-image"), contentType: "image/png" },
    });
    expect(mock.updateMany.mock.calls[0][0].data.leaderboardDeliveryState).toBe("SENDING");
    expect(mock.updateMany.mock.calls[1][0].data.leaderboardDeliveryState).toBe("SENT");
    mock.findMany.mockResolvedValue([{
      ...candidate, leaderboardDeliverySlot: "2026-11-09", leaderboardDeliveryState: "SENT",
    }]);
    await tick("16:01:00");
    expect(mock.post).toHaveBeenCalledTimes(1);
  });

  it("aborts when the claim loses to a parallel sender, visibility change, or settings write", async () => {
    mock.updateMany.mockResolvedValue({ count: 0 });
    await tick();
    expect(mock.post).not.toHaveBeenCalled();

    mock.updateMany.mockResolvedValue({ count: 1 });
    mock.findFirst.mockResolvedValue(null);
    await tick();
    expect(mock.post).not.toHaveBeenCalled();
    expect(mock.updateMany.mock.lastCall?.[0].data).toMatchObject({ leaderboardDeliverySlot: null, leaderboardDeliveryState: null });
  });

  it("skips hidden rankings, disconnected/replaced connections, and changes made after the slot", async () => {
    for (const variation of [
      { campaign: { ...candidate.campaign, brand: { showMemberCommunityAnalytics: false, hiddenMemberBlocks: [] } } },
      { campaign: { ...candidate.campaign, brand: { showMemberCommunityAnalytics: true, hiddenMemberBlocks: ["leaderboard"] } } },
      { guildId: "another-guild" },
      { leaderboardConfiguredAt: at("16:00:01") },
    ]) {
      mock.findMany.mockResolvedValue([{ ...candidate, ...variation }]);
      await tick("16:01:00");
    }
    expect(mock.load).not.toHaveBeenCalled();
    expect(mock.post).not.toHaveBeenCalled();
  });

  it("does not send when Discord says the channel is outside the pinned guild", async () => {
    mock.channel.mockResolvedValue({ ok: true, value: { id: "channel", guild_id: "other", type: 0 } });
    await tick();
    expect(mock.post).not.toHaveBeenCalled();
    expect(mock.load).not.toHaveBeenCalled();
  });

  it("replays a possible partial success only inside the nonce window, with the same nonce", async () => {
    mock.post.mockResolvedValueOnce({ ok: false, failure: { kind: "unavailable", message: "timeout" } });
    await tick();
    expect(mock.updateMany).toHaveBeenCalledTimes(1);
    mock.findMany.mockResolvedValue([{
      ...candidate, updatedAt: at("16:00:00"), leaderboardAttemptedAt: at("16:00:00"),
      leaderboardDeliverySlot: "2026-11-09", leaderboardDeliveryState: "SENDING",
    }]);
    await tick("16:00:30");
    expect(mock.post).toHaveBeenCalledTimes(1);
    await tick("16:01:00");
    expect(mock.post).toHaveBeenCalledTimes(2);
    expect(mock.post.mock.calls[0][3]).toBe(mock.post.mock.calls[1][3]);
    await tick("16:02:00");
    expect(mock.post).toHaveBeenCalledTimes(2);
  });

  it("honors Discord's Retry-After for a definite rejection and can catch up later that day", async () => {
    mock.post.mockResolvedValueOnce({
      ok: false,
      failure: { kind: "rate_limited", retryAfterMs: 90_000, global: false, message: "slow down" },
    });
    await tick();
    const retry = mock.updateMany.mock.calls[1][0].data;
    expect(retry.leaderboardDeliveryState).toBe("RETRY");
    expect(retry.leaderboardAttemptedAt).toEqual(at("16:01:30"));
    mock.findMany.mockResolvedValue([{
      ...candidate, updatedAt: at("16:00:00"), leaderboardDeliverySlot: "2026-11-09", ...retry,
    }]);
    await tick("16:01:00");
    expect(mock.post).toHaveBeenCalledTimes(1);
    await expect(tick("18:00:00")).resolves.toMatchObject({ sent: 1 });
    expect(mock.post).toHaveBeenCalledTimes(2);
  });

  it("surfaces rejected sends as failed without claiming a successful delivery", async () => {
    mock.post.mockResolvedValue({ ok: false, failure: { kind: "forbidden", message: "no" } });
    await expect(tick()).resolves.toMatchObject({ sent: 0, errors: 1 });
    expect(mock.updateMany.mock.calls[1][0].data).toMatchObject({ leaderboardDeliveryState: "FAILED" });
    expect(mock.updateMany.mock.calls[1][0].data).not.toHaveProperty("leaderboardLastSentAt");
  });
});
