/**
 * `/trending` (U8 of tmp/PLAN-discord-trending-drops.md, §8.3) —
 * lib/discord/commands/handle.ts's handleDiscordCommand dispatch.
 *
 * `checkStaffRole` is exercised FOR REAL (not mocked) via
 * DISCORD_STAFF_ROLE_IDS + `interaction.member.roles`, matching the existing
 * convention in handle.test.ts — it's the SAME authorization gate /remind and
 * /note use, and it's already exhaustively covered by guild-org.test.ts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { prismaMock, getTrendingDropsEnabledMock, redisSetMock, enqueueTrendManualTriggerMock, getDiscordMembershipConfigMock } =
  vi.hoisted(() => ({
    prismaMock: {
      discordTrendingFeedConfig: { findFirst: vi.fn() },
      campaignMessaging: { findFirst: vi.fn() },
    },
    getTrendingDropsEnabledMock: vi.fn(),
    redisSetMock: vi.fn(),
    enqueueTrendManualTriggerMock: vi.fn(),
    getDiscordMembershipConfigMock: vi.fn(),
  }));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/site-settings", () => ({ getTrendingDropsEnabled: getTrendingDropsEnabledMock }));
vi.mock("@/lib/redis-pubsub", () => ({ getPublisher: () => ({ set: redisSetMock }) }));
vi.mock("@/lib/queue", () => ({ enqueueTrendManualTrigger: enqueueTrendManualTriggerMock }));
vi.mock("@/lib/discord/community-config", () => ({
  getDiscordMembershipConfig: getDiscordMembershipConfigMock,
}));

import { handleDiscordCommand } from "@/lib/discord/commands/handle";
import type { CommandInteraction } from "@/lib/discord/commands/interaction";

// Valid Discord snowflakes are 17-20 digits (staffRoleAllowlist rejects
// anything shorter, treating it as "not configured" — fail closed).
const STAFF_ROLE = "111111111111111111";
const OTHER_ROLE = "222222222222222222";

function trendingInteraction(overrides: Partial<CommandInteraction> = {}): CommandInteraction {
  return {
    type: 2,
    data: { name: "trending", options: [] },
    member: { user: { id: "999", username: "staffer" }, roles: [STAFF_ROLE] },
    channel_id: "chan1",
    guild_id: "guild1",
    token: "interaction-token-abc",
    application_id: "app1",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.DISCORD_STAFF_ROLE_IDS = STAFF_ROLE;
  getTrendingDropsEnabledMock.mockResolvedValue(true);
  redisSetMock.mockResolvedValue("OK");
  getDiscordMembershipConfigMock.mockReturnValue({
    configured: true,
    value: { botToken: "tok", guildId: "guild1" },
  });
});

afterEach(() => {
  delete process.env.DISCORD_STAFF_ROLE_IDS;
});

describe("/trending", () => {
  it("refuses ephemerally when the platform kill switch is off, before any other check", async () => {
    getTrendingDropsEnabledMock.mockResolvedValue(false);
    const res = await handleDiscordCommand(trendingInteraction());
    expect(res.type).toBe(4); // CHANNEL_MESSAGE_WITH_SOURCE, not deferred
    expect((res.data?.content as string) || "").toMatch(/turned off/i);
    expect(prismaMock.discordTrendingFeedConfig.findFirst).not.toHaveBeenCalled();
  });

  it("refuses when DISCORD_STAFF_ROLE_IDS is unconfigured (fail closed)", async () => {
    delete process.env.DISCORD_STAFF_ROLE_IDS;
    const res = await handleDiscordCommand(trendingInteraction());
    expect((res.data?.content as string) || "").toMatch(/don't know who counts as staff/i);
  });

  it("refuses a caller with no staff role", async () => {
    const res = await handleDiscordCommand(
      trendingInteraction({ member: { user: { id: "999" }, roles: [OTHER_ROLE] } }),
    );
    expect((res.data?.content as string) || "").toMatch(/don't have a staff role/i);
  });

  it("refuses when this channel has no feed configured", async () => {
    prismaMock.discordTrendingFeedConfig.findFirst.mockResolvedValue(null);
    const res = await handleDiscordCommand(trendingInteraction());
    expect((res.data?.content as string) || "").toMatch(/doesn't have a trending-drops feed/i);
    expect(enqueueTrendManualTriggerMock).not.toHaveBeenCalled();
  });

  it("refuses when the config is blocked (org circuit breaker)", async () => {
    prismaMock.discordTrendingFeedConfig.findFirst.mockResolvedValue({
      id: "cfg1",
      brandId: null,
      blockedAt: new Date(),
      blockedReason: "401",
    });
    const res = await handleDiscordCommand(trendingInteraction());
    expect((res.data?.content as string) || "").toMatch(/currently blocked/i);
  });

  it("refuses a second invocation inside the cooldown window", async () => {
    prismaMock.discordTrendingFeedConfig.findFirst.mockResolvedValue({
      id: "cfg1",
      brandId: null,
      blockedAt: null,
    });
    redisSetMock.mockResolvedValue(null); // NX lost — already claimed
    const res = await handleDiscordCommand(trendingInteraction());
    expect((res.data?.content as string) || "").toMatch(/already queued for this channel/i);
    expect(enqueueTrendManualTriggerMock).not.toHaveBeenCalled();
  });

  it("success: enqueues a manual-trigger job and returns a type-5 deferral", async () => {
    prismaMock.discordTrendingFeedConfig.findFirst.mockResolvedValue({
      id: "cfg1",
      brandId: null,
      blockedAt: null,
    });

    const res = await handleDiscordCommand(trendingInteraction());

    expect(res.type).toBe(5); // DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE
    expect(res.data?.flags).toBe(64); // still ephemeral
    expect(enqueueTrendManualTriggerMock).toHaveBeenCalledWith(
      expect.objectContaining({
        feedConfigId: "cfg1",
        interactionToken: "interaction-token-abc",
        applicationId: "app1",
      }),
    );
  });

  it("cooldown key is scoped per channel", async () => {
    prismaMock.discordTrendingFeedConfig.findFirst.mockResolvedValue({
      id: "cfg1",
      brandId: null,
      blockedAt: null,
    });
    await handleDiscordCommand(trendingInteraction({ channel_id: "chanXYZ" }));
    expect(redisSetMock).toHaveBeenCalledWith(
      "trending:cooldown:chanXYZ",
      "1",
      "EX",
      300,
      "NX",
    );
  });
});
