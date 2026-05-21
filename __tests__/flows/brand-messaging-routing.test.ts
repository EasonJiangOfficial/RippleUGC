/**
 * Systemic test: brand-scoped messaging routing.
 *
 * Verifies that for ANY brand-creator pair, feedback dispatch for a creator's
 * post on a brand campaign targets the BRAND's master-campaign Discord/Slack
 * channel — not the creator's copy of the campaign, not another brand's.
 *
 * Also covers the fallback: a brand campaign with no messaging configured
 * should silently skip Discord/Slack and leave the post as on-site approval.
 *
 * And: a personal (non-brand) campaign with its own creator-side Discord
 * config still routes to the creator's channel (backward compat).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// Hoisted mocks so they're installed before imports.
const mocks = vi.hoisted(() => ({
  prisma: {
    campaign: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
    },
    campaignMessaging: {
      findMany: vi.fn(),
      count: vi.fn(),
    },
    video: {
      findUnique: vi.fn(),
    },
    approvalRecord: {
      create: vi.fn(),
      findMany: vi.fn(),
    },
  },
  decrypt: vi.fn((token: string) => `decrypted:${token}`),
  postQueue: { add: vi.fn() },
  publishPostEvent: vi.fn(),
  discord: {
    sendApprovalMessage: vi.fn(async () => "msg-discord-1"),
    sendInfoMessage: vi.fn(async () => "msg-discord-2"),
    updateApprovalMessage: vi.fn(),
  },
  slack: {
    sendApprovalMessage: vi.fn(async () => "msg-slack-1"),
    sendInfoMessage: vi.fn(async () => "msg-slack-2"),
    updateApprovalMessage: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/encrypt", () => ({ decrypt: mocks.decrypt, encrypt: vi.fn() }));
vi.mock("@/lib/queue", () => ({ postQueue: mocks.postQueue, warmupQueue: {} }));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: mocks.publishPostEvent }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: vi.fn(async () => "https://signed.example/video.mp4") }));
vi.mock("@/lib/messaging/discord", () => mocks.discord);
vi.mock("@/lib/messaging/slack", () => mocks.slack);

const { notifyNewPost, resolveMessagingSourceCampaignId } = await import("@/lib/messaging");

interface FakePost {
  id: string;
  description: string;
  scheduledAt: Date;
  videoId: string;
  status: string;
  campaign: { id: string; name: string } | null;
  user?: { name: string | null; email: string } | null;
}

function buildPost(overrides: Partial<FakePost> = {}): FakePost {
  return {
    id: "post-1",
    description: "test",
    scheduledAt: new Date(Date.now() + 60 * 60 * 1000),
    videoId: "vid-1",
    status: "PENDING_APPROVAL",
    campaign: { id: "creator-copy-campaign", name: "Acme UGC Program" },
    user: { name: "Jane", email: "jane@x.com" },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  // Default: no video (skips signed URL)
  mocks.prisma.video.findUnique.mockResolvedValue(null);
  mocks.prisma.approvalRecord.create.mockResolvedValue({ id: "ar-1" });
});

describe("resolveMessagingSourceCampaignId", () => {
  it("returns the campaign itself for a personal (non-brand) campaign", async () => {
    mocks.prisma.campaign.findUnique.mockResolvedValueOnce({
      id: "personal-1",
      brandId: null,
    });

    const result = await resolveMessagingSourceCampaignId("personal-1");

    expect(result).toBe("personal-1");
    expect(mocks.prisma.campaign.findFirst).not.toHaveBeenCalled();
  });

  it("returns the brand's master campaign for a brand campaign", async () => {
    mocks.prisma.campaign.findUnique.mockResolvedValueOnce({
      id: "creator-copy-123",
      brandId: "brand-xyz",
    });
    mocks.prisma.campaign.findFirst.mockResolvedValueOnce({ id: "master-campaign-xyz" });

    const result = await resolveMessagingSourceCampaignId("creator-copy-123");

    expect(result).toBe("master-campaign-xyz");
    expect(mocks.prisma.campaign.findFirst).toHaveBeenCalledWith({
      where: { brandId: "brand-xyz", userId: "brand-xyz" },
      select: { id: true },
    });
  });

  it("returns null when the campaign doesn't exist", async () => {
    mocks.prisma.campaign.findUnique.mockResolvedValueOnce(null);
    const result = await resolveMessagingSourceCampaignId("ghost-campaign");
    expect(result).toBeNull();
  });

  it("falls back to the campaign itself when brand has no master (legacy)", async () => {
    mocks.prisma.campaign.findUnique.mockResolvedValueOnce({
      id: "creator-copy-999",
      brandId: "brand-legacy",
    });
    mocks.prisma.campaign.findFirst.mockResolvedValueOnce(null);

    const result = await resolveMessagingSourceCampaignId("creator-copy-999");

    expect(result).toBe("creator-copy-999");
  });
});

describe("notifyNewPost — brand campaign routing", () => {
  it("routes feedback to the BRAND's master channel, not the creator copy", async () => {
    // Setup: creator-copy-campaign is linked to brand 'brand-xyz'.
    // The brand has a Discord integration on master-campaign-xyz.
    mocks.prisma.campaign.findUnique.mockResolvedValueOnce({
      id: "creator-copy-campaign",
      brandId: "brand-xyz",
    });
    mocks.prisma.campaign.findFirst.mockResolvedValueOnce({ id: "master-campaign-xyz" });
    mocks.prisma.campaignMessaging.findMany.mockResolvedValueOnce([
      {
        id: "mi-1",
        platform: "DISCORD",
        campaignId: "master-campaign-xyz",
        botAccessToken: "encrypted-bot",
        channelId: "discord-chan-brand",
        guildId: "guild-brand",
        mentionUserIds: [],
        mentionRoleIds: [],
      },
    ]);

    const result = await notifyNewPost(buildPost());

    // The findMany MUST have been called with the brand's master ID, not the
    // creator's copy — this is the load-bearing assertion for "systemic".
    expect(mocks.prisma.campaignMessaging.findMany).toHaveBeenCalledWith({
      where: { campaignId: "master-campaign-xyz" },
    });
    expect(mocks.discord.sendApprovalMessage).toHaveBeenCalledTimes(1);
    const firstCall = mocks.discord.sendApprovalMessage.mock.calls[0] as unknown as [
      { channelId: string },
      unknown,
    ];
    expect(firstCall[0].channelId).toBe("discord-chan-brand");
    expect(result.sent).toContain("Discord");
  });

  it("falls back to on-site approval when brand has no messaging configured", async () => {
    mocks.prisma.campaign.findUnique.mockResolvedValueOnce({
      id: "creator-copy-2",
      brandId: "brand-no-discord",
    });
    mocks.prisma.campaign.findFirst.mockResolvedValueOnce({ id: "master-no-discord" });
    mocks.prisma.campaignMessaging.findMany.mockResolvedValueOnce([]);

    const result = await notifyNewPost(
      buildPost({ campaign: { id: "creator-copy-2", name: "Acme" } }),
    );

    expect(mocks.discord.sendApprovalMessage).not.toHaveBeenCalled();
    expect(mocks.slack.sendApprovalMessage).not.toHaveBeenCalled();
    expect(result.sent).toHaveLength(0);
    expect(result.skipped.length).toBeGreaterThan(0);
  });

  it("uses the creator's own channel for personal (non-brand) campaigns", async () => {
    mocks.prisma.campaign.findUnique.mockResolvedValueOnce({
      id: "personal-creator-camp",
      brandId: null,
    });
    mocks.prisma.campaignMessaging.findMany.mockResolvedValueOnce([
      {
        id: "mi-2",
        platform: "DISCORD",
        campaignId: "personal-creator-camp",
        botAccessToken: "enc-creator-bot",
        channelId: "discord-chan-creator",
        guildId: "guild-creator",
        mentionUserIds: [],
        mentionRoleIds: [],
      },
    ]);

    await notifyNewPost(
      buildPost({
        campaign: { id: "personal-creator-camp", name: "Jane's Personal" },
      }),
    );

    // Must look up by the creator's campaign id directly.
    expect(mocks.prisma.campaignMessaging.findMany).toHaveBeenCalledWith({
      where: { campaignId: "personal-creator-camp" },
    });
    // And must NOT have tried to resolve a brand master.
    expect(mocks.prisma.campaign.findFirst).not.toHaveBeenCalled();
    expect(mocks.discord.sendApprovalMessage).toHaveBeenCalledTimes(1);
  });

  it("does not cross brands — two brands with same-named campaigns stay isolated", async () => {
    // Brand A's creator posts — should hit brand A's master, never brand B's.
    mocks.prisma.campaign.findUnique.mockResolvedValueOnce({
      id: "creator-copy-a",
      brandId: "brand-A",
    });
    mocks.prisma.campaign.findFirst.mockResolvedValueOnce({ id: "master-A" });
    mocks.prisma.campaignMessaging.findMany.mockResolvedValueOnce([
      {
        id: "mi-a",
        platform: "DISCORD",
        campaignId: "master-A",
        botAccessToken: "enc-A",
        channelId: "chan-A",
        guildId: "guild-A",
        mentionUserIds: [],
        mentionRoleIds: [],
      },
    ]);

    await notifyNewPost(
      buildPost({ campaign: { id: "creator-copy-a", name: "Program" } }),
    );

    const call = mocks.prisma.campaign.findFirst.mock.calls[0]?.[0];
    // The lookup filter must target brand A specifically.
    expect(call?.where?.brandId).toBe("brand-A");
    expect(mocks.discord.sendApprovalMessage).toHaveBeenCalled();
    const aCall = mocks.discord.sendApprovalMessage.mock.calls[0] as unknown as [
      { channelId: string },
      unknown,
    ];
    expect(aCall[0].channelId).toBe("chan-A");
  });
});
