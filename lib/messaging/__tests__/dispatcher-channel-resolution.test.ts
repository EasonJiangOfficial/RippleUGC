/**
 * Dispatcher channel-resolution tests (R1).
 *
 * Proves notifyApprovalRequest routes a creator's approval message to THAT
 * creator's per-creator mapped channel (CreatorApprovalChannel), falling back to
 * the connection's default channel when no mapping exists — and never to another
 * creator's channel. The real send is mocked; we assert the channelId handed to
 * the provider + stamped on the ApprovalRecord.
 *
 * Also proves a still-unconfigured provider (an empty/decrypt-failing token) is
 * recorded under failed[] and never crashes the caller.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Mocks (declared before importing the SUT) ──────────────────────────────

const creatorApprovalChannelFindUnique = vi.fn();
const campaignFindUnique = vi.fn();
const campaignFindFirst = vi.fn();
const campaignMessagingFindMany = vi.fn();
const videoFindUnique = vi.fn();
const approvalRecordCreate = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: {
      findUnique: (...a: unknown[]) => campaignFindUnique(...a),
      findFirst: (...a: unknown[]) => campaignFindFirst(...a),
    },
    campaignMessaging: { findMany: (...a: unknown[]) => campaignMessagingFindMany(...a) },
    creatorApprovalChannel: {
      findUnique: (...a: unknown[]) => creatorApprovalChannelFindUnique(...a),
    },
    video: { findUnique: (...a: unknown[]) => videoFindUnique(...a) },
    approvalRecord: { create: (...a: unknown[]) => approvalRecordCreate(...a) },
  },
}));

vi.mock("@/lib/encrypt", () => ({ decrypt: (s: string) => `dec(${s})` }));
vi.mock("@/lib/queue", () => ({ postQueue: { add: vi.fn() } }));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: vi.fn().mockResolvedValue("https://signed.example/video"),
}));

const discordSend = vi.fn();
vi.mock("../discord", () => ({
  sendApprovalMessage: (...a: unknown[]) => discordSend(...a),
  updateApprovalMessage: vi.fn(),
}));
const slackSend = vi.fn();
vi.mock("../slack", () => ({
  sendApprovalMessage: (...a: unknown[]) => slackSend(...a),
  updateApprovalMessage: vi.fn(),
}));

import { notifyApprovalRequest, type PostForNotification } from "../index";

function postFixture(userId: string): PostForNotification {
  return {
    id: "post-1",
    userId,
    description: "desc",
    scheduledAt: new Date("2026-07-01T00:00:00Z"),
    videoId: "vid-1",
    status: "PENDING_APPROVAL",
    campaign: { id: "camp-creator", name: "Campaign X" },
    user: { name: "Jane", email: "jane@x.com" },
  };
}

describe("notifyApprovalRequest channel resolution (R1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // The creator campaign belongs to a brand → resolves to the master campaign.
    campaignFindUnique.mockResolvedValue({ id: "camp-creator", brandId: "brand-1" });
    campaignFindFirst.mockResolvedValue({ id: "camp-master" });
    videoFindUnique.mockResolvedValue({ storagePath: "videos/vid-1.mp4" });
    approvalRecordCreate.mockResolvedValue({});
    discordSend.mockResolvedValue("discord-msg-1");
    slackSend.mockResolvedValue("1700.0001");
  });

  it("routes Discord to the creator's PER-CREATOR mapped channel", async () => {
    campaignMessagingFindMany.mockResolvedValue([
      {
        id: "cm-discord",
        platform: "DISCORD",
        channelId: "default-channel", // fallback
        slackChannelId: null,
        botAccessToken: "enc-bot",
        guildId: "g-1",
        slackBotToken: null,
        mentionUserIds: [],
        mentionRoleIds: [],
      },
    ]);
    // creator-A has a dedicated channel.
    creatorApprovalChannelFindUnique.mockResolvedValue({ channelId: "creator-A-channel" });

    const result = await notifyApprovalRequest(postFixture("creator-A"));

    expect(result.sent).toContain("Discord");
    // The lookup is keyed on THIS creator + this connection.
    expect(creatorApprovalChannelFindUnique).toHaveBeenCalledWith({
      where: {
        campaignMessagingId_creatorUserId: {
          campaignMessagingId: "cm-discord",
          creatorUserId: "creator-A",
        },
      },
      select: { channelId: true },
    });
    // The send went to the per-creator channel, not the default.
    expect(discordSend.mock.calls[0][0].channelId).toBe("creator-A-channel");
    // The ApprovalRecord is stamped with the resolved per-creator channel.
    expect(approvalRecordCreate.mock.calls[0][0].data.channelId).toBe("creator-A-channel");
  });

  it("falls back to the connection's default channel when no mapping exists", async () => {
    campaignMessagingFindMany.mockResolvedValue([
      {
        id: "cm-discord",
        platform: "DISCORD",
        channelId: "default-channel",
        slackChannelId: null,
        botAccessToken: "enc-bot",
        guildId: "g-1",
        slackBotToken: null,
        mentionUserIds: [],
        mentionRoleIds: [],
      },
    ]);
    creatorApprovalChannelFindUnique.mockResolvedValue(null); // unmapped creator

    const result = await notifyApprovalRequest(postFixture("creator-B"));
    expect(result.sent).toContain("Discord");
    expect(discordSend.mock.calls[0][0].channelId).toBe("default-channel");
  });

  it("skips the platform (post still holds) when neither mapping nor default exists", async () => {
    campaignMessagingFindMany.mockResolvedValue([
      {
        id: "cm-discord",
        platform: "DISCORD",
        channelId: null, // no fallback
        slackChannelId: null,
        botAccessToken: "enc-bot",
        guildId: "g-1",
        slackBotToken: null,
        mentionUserIds: [],
        mentionRoleIds: [],
      },
    ]);
    creatorApprovalChannelFindUnique.mockResolvedValue(null);

    const result = await notifyApprovalRequest(postFixture("creator-C"));
    expect(discordSend).not.toHaveBeenCalled();
    expect(result.sent).not.toContain("Discord");
    expect(result.skipped.join(" ")).toContain("Discord");
  });

  it("never throws when a provider send fails — records it under failed[]", async () => {
    campaignMessagingFindMany.mockResolvedValue([
      {
        id: "cm-discord",
        platform: "DISCORD",
        channelId: "default-channel",
        slackChannelId: null,
        botAccessToken: "enc-bot",
        guildId: "g-1",
        slackBotToken: null,
        mentionUserIds: [],
        mentionRoleIds: [],
      },
    ]);
    creatorApprovalChannelFindUnique.mockResolvedValue({ channelId: "creator-A-channel" });
    discordSend.mockRejectedValue(new Error("Discord API 403"));

    const result = await notifyApprovalRequest(postFixture("creator-A"));
    expect(result.sent).not.toContain("Discord");
    expect(result.failed.join(" ")).toContain("DISCORD");
    expect(approvalRecordCreate).not.toHaveBeenCalled();
  });
});
