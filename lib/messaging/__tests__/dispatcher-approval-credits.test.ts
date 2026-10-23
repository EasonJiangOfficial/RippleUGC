/**
 * ⛳ THE DISPATCHER MUST PUT THE PRICE ON THE PAYLOAD.
 *
 * `approvalEmbed`/`approvalBlocks` can only render a figure the dispatcher
 * hands them. This proves `notifyApprovalRequest` derives it the SAME way every
 * in-app approval surface does — `premiumApproveCredits(targetCount)`, gated on
 * the row's own `premiumRail` flag — so the bot message and the brand queue can
 * never quote two different prices for one post.
 *
 * ⛳ AND THAT IT READS THE ROW rather than trusting the caller. An optional
 * `premiumRail` on `PostForNotification` would make "free post" and "caller
 * forgot" the same payload, so the warning would disappear the first time a
 * second notify site was added. The last test here is that guard.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const campaignFindUnique = vi.fn();
const campaignFindFirst = vi.fn();
const campaignMessagingFindMany = vi.fn();
const creatorApprovalChannelFindUnique = vi.fn();
const videoFindUnique = vi.fn();
const approvalRecordCreate = vi.fn();
const scheduledPostFindUnique = vi.fn();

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
    scheduledPost: { findUnique: (...a: unknown[]) => scheduledPostFindUnique(...a) },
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
import { premiumApproveCredits } from "@/lib/plan/premium-rail";

/** The row the dispatcher reads to price the approval. */
function railRow(premiumRail: boolean, targets: number, platform = "INSTAGRAM") {
  return { premiumRail, targets: Array.from({ length: targets }, () => ({ connectedAccount: { platform } })) };
}

function postFixture(
  extra: Partial<PostForNotification> = {},
): PostForNotification {
  return {
    id: "post-1",
    userId: "creator-A",
    description: "desc",
    scheduledAt: new Date("2026-07-01T00:00:00Z"),
    videoId: "vid-1",
    status: "PENDING_APPROVAL",
    campaign: { id: "camp-creator", name: "Campaign X" },
    user: { name: "Jane", email: "jane@x.com" },
    ...extra,
  };
}

describe("notifyApprovalRequest carries the approval price", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    campaignFindUnique.mockResolvedValue({ id: "camp-creator", brandId: "brand-1" });
    campaignFindFirst.mockResolvedValue({ id: "camp-master" });
    videoFindUnique.mockResolvedValue({ storagePath: "videos/vid-1.mp4" });
    approvalRecordCreate.mockResolvedValue({});
    creatorApprovalChannelFindUnique.mockResolvedValue({ channelId: "c-1" });
    discordSend.mockResolvedValue("discord-msg-1");
    slackSend.mockResolvedValue("1700.0001");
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
      {
        id: "cm-slack",
        platform: "SLACK",
        channelId: null,
        slackChannelId: "default-slack",
        botAccessToken: null,
        guildId: null,
        slackBotToken: "enc-slack",
        mentionUserIds: [],
        mentionRoleIds: [],
      },
    ]);
  });

  it("a BOOSTED post prices the payload per platform, on both providers", async () => {
    scheduledPostFindUnique.mockResolvedValue(railRow(true, 3));

    await notifyApprovalRequest(postFixture());

    expect(discordSend.mock.calls[0][1].approveCredits).toBe(
      premiumApproveCredits(3),
    );
    expect(slackSend.mock.calls[0][1].approveCredits).toBe(
      premiumApproveCredits(3),
    );
  });

  it("a Snapchat target is priced like every platform; a Snapchat-only Boosted post approves for 0.5", async () => {
    scheduledPostFindUnique.mockResolvedValue({ premiumRail: true, targets: [{ connectedAccount: { platform: "INSTAGRAM" } }, { connectedAccount: { platform: "SNAPCHAT" } }] });
    await notifyApprovalRequest(postFixture());
    expect(discordSend.mock.calls[0][1].approveCredits).toBe(premiumApproveCredits(2));
    vi.clearAllMocks();
    discordSend.mockResolvedValue("discord-msg-2"); slackSend.mockResolvedValue("1700.0002");
    scheduledPostFindUnique.mockResolvedValue(railRow(true, 1, "SNAPCHAT"));
    await notifyApprovalRequest(postFixture());
    expect(discordSend.mock.calls[0][1].approveCredits).toBe(0.5);
  });

  it("M2: an Instagram -> Facebook crosspost the deal turns on adds its unit, as the debit charges it", async () => {
    scheduledPostFindUnique.mockResolvedValue({ premiumRail: true, campaign: { boostedFacebookCrosspost: true }, targets: [
      { igFacebookCrosspost: null, connectedAccount: { platform: "INSTAGRAM", provider: "PARTNER", swelloAccountMapping: { facebookLinked: true } } },
      { igFacebookCrosspost: null, connectedAccount: { platform: "SNAPCHAT", provider: "PARTNER", swelloAccountMapping: null } },
    ] });
    await notifyApprovalRequest(postFixture());
    expect(discordSend.mock.calls[0][1].approveCredits).toBe(premiumApproveCredits(3));
  });

  it("a FREE post carries no price — the surfaces render nothing", async () => {
    scheduledPostFindUnique.mockResolvedValue(railRow(false, 3));

    await notifyApprovalRequest(postFixture());

    expect(discordSend.mock.calls[0][1].approveCredits).toBeNull();
    expect(slackSend.mock.calls[0][1].approveCredits).toBeNull();
  });

  it("the price comes from the ROW, so no caller can omit it", async () => {
    scheduledPostFindUnique.mockResolvedValue(railRow(true, 2));

    // The caller passes NOTHING about the rail — the fixture is the plain shape
    // `app/api/posts/route.ts` has always sent — and the price still lands.
    await notifyApprovalRequest(postFixture());

    expect(scheduledPostFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "post-1" } }),
    );
    expect(discordSend.mock.calls[0][1].approveCredits).toBe(
      premiumApproveCredits(2),
    );
  });

  it("a failed price read degrades to NO line, never to a wrong one", async () => {
    // notify must never throw — a held post has to stay decidable on-site.
    scheduledPostFindUnique.mockRejectedValue(new Error("db down"));

    const result = await notifyApprovalRequest(postFixture());

    expect(result.sent).toEqual(expect.arrayContaining(["Discord", "Slack"]));
    expect(discordSend.mock.calls[0][1].approveCredits).toBeNull();
  });
});
