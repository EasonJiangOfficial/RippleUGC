/**
 * Integration flow: notifyApprovalRequest — per-creator channel resolution (R1).
 *
 * Covers test-matrix INT-3 (creator's mapped channel + ApprovalRecord.channelId
 * == resolved channel), INT-8 (two creators on one brand campaign each land in
 * their OWN channel — never cross-routed), U-6 (resolver fallback chain), and
 * EDGE-11 (unmapped creator with no fallback ⇒ skip, NOT throw — post still
 * holds). The Discord/Slack providers are foundation stubs, so we mock the
 * send to return a message id and assert the resolved channel was used.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const store = vi.hoisted(() => ({
  campaigns: new Map<string, any>(),
  messaging: [] as any[],
  creatorChannels: [] as any[],
  approvalRecords: [] as any[],
  videos: new Map<string, any>(),
  seq: 0,
}));

const discordSend = vi.hoisted(() => vi.fn(async (..._a: any[]) => "discord-msg-1"));
const slackSend = vi.hoisted(() => vi.fn(async (..._a: any[]) => "slack-ts-1"));

vi.mock("@/lib/prisma", () => {
  const genId = () => `id-${++store.seq}`;
  const matchWhere = (row: any, where: any) =>
    Object.entries(where ?? {}).every(([k, v]) => row[k] === v);
  return {
    prisma: {
      campaign: {
        findUnique: vi.fn(async ({ where }: any) =>
          store.campaigns.get(where.id) ?? null,
        ),
        findFirst: vi.fn(async ({ where }: any) => {
          for (const c of store.campaigns.values()) {
            if (matchWhere(c, where)) return c;
          }
          return null;
        }),
      },
      campaignMessaging: {
        findMany: vi.fn(async ({ where }: any) =>
          store.messaging.filter((m) => matchWhere(m, where)),
        ),
      },
      creatorApprovalChannel: {
        findUnique: vi.fn(async ({ where }: any) => {
          const key = where.campaignMessagingId_creatorUserId;
          return (
            store.creatorChannels.find(
              (c) =>
                c.campaignMessagingId === key.campaignMessagingId &&
                c.creatorUserId === key.creatorUserId,
            ) ?? null
          );
        }),
      },
      approvalRecord: {
        create: vi.fn(async ({ data }: any) => {
          const rec = { id: genId(), status: "PENDING", ...data };
          store.approvalRecords.push(rec);
          return rec;
        }),
      },
      video: {
        findUnique: vi.fn(async ({ where }: any) =>
          store.videos.get(where.id) ?? null,
        ),
      },
    },
  };
});

vi.mock("@/lib/encrypt", () => ({ decrypt: (s: string) => `dec:${s}` }));
vi.mock("@/lib/queue", () => ({ postQueue: { add: vi.fn() } }));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: async () => "https://signed.example/v.mp4",
}));
vi.mock("@/lib/messaging/discord", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return { ...actual, sendApprovalMessage: (...a: unknown[]) => discordSend(...a) };
});
vi.mock("@/lib/messaging/slack", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return { ...actual, sendApprovalMessage: (...a: unknown[]) => slackSend(...a) };
});

import { notifyApprovalRequest } from "@/lib/messaging";

beforeEach(() => {
  store.campaigns.clear();
  store.messaging.length = 0;
  store.creatorChannels.length = 0;
  store.approvalRecords.length = 0;
  store.videos.clear();
  store.seq = 0;
  discordSend.mockClear();
  slackSend.mockClear();
  // An own (non-brand) campaign so resolveMessagingSourceCampaignId returns self.
  store.campaigns.set("camp-1", { id: "camp-1", brandId: null });
  store.videos.set("vid-1", { id: "vid-1", storagePath: "p/v.mp4", filename: "v.mp4" });
});

function basePost(userId: string) {
  return {
    id: `post-${userId}`,
    userId,
    description: "hi",
    scheduledAt: new Date(Date.now() + 60_000),
    videoId: "vid-1",
    status: "PENDING_APPROVAL",
    campaign: { id: "camp-1", name: "Camp" },
    user: { name: "C", email: "c@x.com" },
  };
}

describe("notifyApprovalRequest — INT-3 mapped channel + ApprovalRecord", () => {
  it("routes to the creator's mapped Discord channel and stamps the record with it", async () => {
    store.messaging.push({
      id: "msg-1",
      campaignId: "camp-1",
      platform: "DISCORD",
      guildId: "g1",
      channelId: "fallback-chan",
      slackChannelId: null,
      botAccessToken: "tok",
      slackBotToken: null,
      mentionUserIds: [],
      mentionRoleIds: [],
    });
    store.creatorChannels.push({
      campaignMessagingId: "msg-1",
      creatorUserId: "creatorA",
      channelId: "chanA",
    });

    const res = await notifyApprovalRequest(basePost("creatorA"));

    expect(res.sent).toContain("Discord");
    // The send used the creator's mapped channel, not the fallback.
    expect(((discordSend.mock.calls[0] as any[])[0] as any).channelId).toBe("chanA");
    // The ApprovalRecord is stamped with the RESOLVED channel.
    expect(store.approvalRecords[0].channelId).toBe("chanA");
  });
});

describe("notifyApprovalRequest — INT-8 two creators never cross-routed", () => {
  it("each creator's post lands in its OWN channel", async () => {
    store.messaging.push({
      id: "msg-1",
      campaignId: "camp-1",
      platform: "DISCORD",
      guildId: "g1",
      channelId: null,
      slackChannelId: null,
      botAccessToken: "tok",
      slackBotToken: null,
      mentionUserIds: [],
      mentionRoleIds: [],
    });
    store.creatorChannels.push(
      { campaignMessagingId: "msg-1", creatorUserId: "creatorA", channelId: "chanA" },
      { campaignMessagingId: "msg-1", creatorUserId: "creatorB", channelId: "chanB" },
    );

    await notifyApprovalRequest(basePost("creatorA"));
    await notifyApprovalRequest(basePost("creatorB"));

    expect(((discordSend.mock.calls[0] as any[])[0] as any).channelId).toBe("chanA");
    expect(((discordSend.mock.calls[1] as any[])[0] as any).channelId).toBe("chanB");
    const channels = store.approvalRecords.map((r) => r.channelId).sort();
    expect(channels).toEqual(["chanA", "chanB"]);
  });
});

describe("notifyApprovalRequest — U-6 resolver fallback chain", () => {
  it("unmapped creator falls back to the connection's default channel", async () => {
    store.messaging.push({
      id: "msg-1",
      campaignId: "camp-1",
      platform: "DISCORD",
      guildId: "g1",
      channelId: "default-chan",
      slackChannelId: null,
      botAccessToken: "tok",
      slackBotToken: null,
      mentionUserIds: [],
      mentionRoleIds: [],
    });
    // No creatorChannels mapping for this creator.

    const res = await notifyApprovalRequest(basePost("creatorX"));

    expect(res.sent).toContain("Discord");
    expect(((discordSend.mock.calls[0] as any[])[0] as any).channelId).toBe("default-chan");
  });
});

describe("notifyApprovalRequest — EDGE-11 no mapping + no fallback ⇒ skip (not throw)", () => {
  it("skips the platform; never throws; no ApprovalRecord; post stays held", async () => {
    store.messaging.push({
      id: "msg-1",
      campaignId: "camp-1",
      platform: "DISCORD",
      guildId: "g1",
      channelId: null, // no fallback
      slackChannelId: null,
      botAccessToken: "tok",
      slackBotToken: null,
      mentionUserIds: [],
      mentionRoleIds: [],
    });

    const res = await notifyApprovalRequest(basePost("creatorY"));

    expect(res.sent).toHaveLength(0);
    expect(res.skipped.some((s) => /no channel mapped/i.test(s))).toBe(true);
    expect(discordSend).not.toHaveBeenCalled();
    expect(store.approvalRecords).toHaveLength(0);
  });
});

describe("notifyApprovalRequest — no integrations ⇒ skip cleanly", () => {
  it("a campaign with no messaging connection records a skip, not a failure", async () => {
    const res = await notifyApprovalRequest(basePost("creatorZ"));
    expect(res.skipped.length).toBeGreaterThan(0);
    expect(res.failed).toHaveLength(0);
  });
});
