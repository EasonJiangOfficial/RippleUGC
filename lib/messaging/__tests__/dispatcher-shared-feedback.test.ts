/**
 * handleApprovalDecision — shared community feedback channel.
 *
 * Proves the optional CampaignMessaging.feedbackChannelId behavior against the
 * in-memory prisma (same compare-and-set store as the decision-email suite):
 *   - a REASONED reject posts the community feedback message (mocked provider
 *     REST) to the configured shared channel, with the creator's display name,
 *     the caption snippet, the quoted reason payload, and the public
 *     thumbnail URL — token decrypted via the (mocked) lib/encrypt boundary.
 *   - a REASONLESS reject posts NOTHING.
 *   - no feedbackChannelId configured ⇒ NOTHING is sent.
 *   - a provider send failure NEVER affects the decision (post still REJECTED,
 *     reason persisted, success: true).
 *   - APPROVED never posts.
 *   - winner-only: a losing concurrent rejecter triggers no second post.
 *   - Slack rows post via the Slack provider with the Slack bot token.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const store = vi.hoisted(() => ({
  posts: new Map<string, any>(),
  targets: [] as any[],
  approvalRecords: [] as any[],
  integrations: [] as any[],
}));

const queueAdd = vi.hoisted(() => vi.fn(async (..._a: any[]) => {}));
const publishEvent = vi.hoisted(() => vi.fn((..._a: any[]) => {}));
const sendDecisionEmail = vi.hoisted(() => vi.fn(async (_input: any) => {}));
const discordFeedbackSend = vi.hoisted(() => vi.fn(async (..._a: any[]) => "msg-1"));
const slackFeedbackSend = vi.hoisted(() => vi.fn(async (..._a: any[]) => "1700.1"));

vi.mock("@/lib/prisma", () => {
  const matchWhere = (row: any, where: any) =>
    Object.entries(where ?? {}).every(([k, v]) => row[k] === v);
  const prisma = {
    scheduledPost: {
      findUnique: vi.fn(async ({ where }: any) => {
        const p = store.posts.get(where.id);
        return p ? { ...p } : null;
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const p of store.posts.values()) {
          if (matchWhere(p, where)) {
            Object.assign(p, data);
            count++;
          }
        }
        return { count };
      }),
    },
    postTarget: {
      updateMany: vi.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const t of store.targets) {
          if (matchWhere(t, where)) {
            Object.assign(t, data);
            count++;
          }
        }
        return { count };
      }),
    },
    approvalRecord: {
      findFirst: vi.fn(async ({ where }: any) =>
        store.approvalRecords.find((r) => matchWhere(r, where)) ?? null,
      ),
      findMany: vi.fn(async ({ where }: any) =>
        store.approvalRecords.filter((r) => matchWhere(r, where)),
      ),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    campaign: {
      // resolveMessagingSourceCampaignId: creator campaign → brand master.
      findUnique: vi.fn(async ({ where }: any) =>
        where.id === "camp-1" ? { id: "camp-1", brandId: "brand-1" } : null,
      ),
      findFirst: vi.fn(async () => ({ id: "camp-master" })),
    },
    video: { findUnique: vi.fn(async () => null) },
    creatorApprovalChannel: { findUnique: vi.fn(async () => null) },
    campaignMessaging: {
      // The feedback poster filters on feedbackChannelId != null — honour it
      // so a test that seeds a connection WITHOUT a shared channel proves the
      // OFF-by-default path.
      findMany: vi.fn(async ({ where }: any) => {
        let rows = store.integrations.filter(
          (i) => i.campaignId === where?.campaignId,
        );
        if (where?.feedbackChannelId?.not === null) {
          rows = rows.filter((i) => i.feedbackChannelId != null);
        }
        return rows;
      }),
      findUnique: vi.fn(async () => null),
    },
  };
  return { prisma };
});

vi.mock("@/lib/queue", () => ({
  postQueue: { add: (...a: unknown[]) => queueAdd(...a) },
}));
vi.mock("@/lib/redis-pubsub", () => ({
  publishPostEvent: (...a: unknown[]) => publishEvent(...a),
}));
vi.mock("@/lib/encrypt", () => ({ decrypt: (s: string) => `dec(${s})` }));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: async () => "https://signed.example/v.mp4",
  getPublicUrl: (path: string) => `https://cdn.example/${path}`,
}));
vi.mock("@/lib/email/approval-decision", () => ({
  sendApprovalDecisionEmail: (input: unknown) => sendDecisionEmail(input),
}));
vi.mock("../discord", () => ({
  sendApprovalMessage: vi.fn(),
  sendInfoMessage: vi.fn(),
  updateApprovalMessage: vi.fn(),
  sendFeedbackMessage: (...a: unknown[]) => discordFeedbackSend(...a),
}));
vi.mock("../slack", () => ({
  sendApprovalMessage: vi.fn(),
  sendInfoMessage: vi.fn(),
  updateApprovalMessage: vi.fn(),
  sendFeedbackMessage: (...a: unknown[]) => slackFeedbackSend(...a),
}));

import { handleApprovalDecision } from "@/lib/messaging";

function seedHeldPost(id: string, extra: Partial<Record<string, unknown>> = {}) {
  store.posts.set(id, {
    id,
    userId: "creator-1",
    status: "PENDING_APPROVAL",
    scheduledAt: new Date(Date.now() + 60_000),
    campaignId: "camp-1",
    publishJobId: null,
    rejectionReason: null,
    description: "First line caption",
    user: { name: "Jane Creator", email: "creator@example.com" },
    campaign: { name: "Summer Launch" },
    video: { thumbnailPath: "thumbs/creator-1/vid.jpg" },
    targets: [],
    ...extra,
  });
}

function seedDiscordIntegration(extra: Partial<Record<string, unknown>> = {}) {
  store.integrations.push({
    id: "cm-discord",
    campaignId: "camp-master",
    platform: "DISCORD",
    botAccessToken: "enc-discord-token",
    slackBotToken: null,
    feedbackChannelId: "feedback-channel-1",
    feedbackChannelName: "creator-feedback",
    ...extra,
  });
}

beforeEach(() => {
  store.posts.clear();
  store.targets.length = 0;
  store.approvalRecords.length = 0;
  store.integrations.length = 0;
  vi.clearAllMocks();
  discordFeedbackSend.mockResolvedValue("msg-1");
  slackFeedbackSend.mockResolvedValue("1700.1");
  process.env.NEXTAUTH_URL = "https://app.rippleugc.test";
});

describe("shared feedback channel — reasoned reject posts the community embed", () => {
  it("sends via Discord with the decrypted token, the shared channel, and the feedback payload", async () => {
    seedHeldPost("post-1");
    seedDiscordIntegration();

    const res = await handleApprovalDecision(
      "post-1",
      null,
      "REJECTED",
      "brand-1",
      "Acme",
      undefined,
      { reason: "Hook is too slow. Cut the first 3 seconds." },
    );

    expect(res.success).toBe(true);
    expect(discordFeedbackSend).toHaveBeenCalledTimes(1);
    const [token, channelId, info] = discordFeedbackSend.mock.calls[0];
    expect(token).toBe("dec(enc-discord-token)");
    expect(channelId).toBe("feedback-channel-1");
    expect(info).toMatchObject({
      creatorName: "Jane Creator",
      caption: "First line caption",
      reason: "Hook is too slow. Cut the first 3 seconds.",
      campaignName: "Summer Launch",
      thumbnailUrl: "https://cdn.example/thumbs/creator-1/vid.jpg",
    });
    // Privacy: the payload never carries the creator's email.
    expect(JSON.stringify(info)).not.toContain("creator@example.com");
  });

  it("resolves isBrandSponsored=true for a genuine brand-sponsored campaign", async () => {
    seedHeldPost("post-brand", {
      campaign: {
        name: "Summer Launch",
        brandId: "brand-1",
        brand: { orgType: "BRAND" },
      },
    });
    seedDiscordIntegration();

    await handleApprovalDecision(
      "post-brand",
      null,
      "REJECTED",
      "brand-1",
      "Acme",
      undefined,
      { reason: "Fix the hook" },
    );

    const info = discordFeedbackSend.mock.calls[0][2] as { isBrandSponsored: boolean };
    expect(info.isBrandSponsored).toBe(true);
  });

  it("resolves isBrandSponsored=false for a COMMUNITY campaign (Ripple-team feedback)", async () => {
    seedHeldPost("post-comm", {
      campaign: {
        name: "Community Campaign",
        brandId: "community-org",
        brand: { orgType: "COMMUNITY" },
      },
    });
    seedDiscordIntegration();

    await handleApprovalDecision(
      "post-comm",
      null,
      "REJECTED",
      "brand-1",
      "Acme",
      undefined,
      { reason: "Fix the hook" },
    );

    const info = discordFeedbackSend.mock.calls[0][2] as { isBrandSponsored: boolean };
    expect(info.isBrandSponsored).toBe(false);
  });

  it("sends via Slack for a SLACK row (Slack bot token)", async () => {
    seedHeldPost("post-2");
    store.integrations.push({
      id: "cm-slack",
      campaignId: "camp-master",
      platform: "SLACK",
      botAccessToken: null,
      slackBotToken: "enc-slack-token",
      feedbackChannelId: "C-FEEDBACK",
      feedbackChannelName: "creator-feedback",
    });

    const res = await handleApprovalDecision(
      "post-2",
      null,
      "REJECTED",
      "brand-1",
      "Acme",
      undefined,
      { reason: "Wrong hashtag" },
    );

    expect(res.success).toBe(true);
    expect(slackFeedbackSend).toHaveBeenCalledTimes(1);
    const [token, channelId, info] = slackFeedbackSend.mock.calls[0];
    expect(token).toBe("dec(enc-slack-token)");
    expect(channelId).toBe("C-FEEDBACK");
    expect(info.reason).toBe("Wrong hashtag");
    expect(discordFeedbackSend).not.toHaveBeenCalled();
  });

  it("a creator without a display name falls back to a neutral label (never the email)", async () => {
    seedHeldPost("post-3", { user: { name: null, email: "secret@example.com" } });
    seedDiscordIntegration();
    await handleApprovalDecision(
      "post-3",
      null,
      "REJECTED",
      "brand-1",
      "Acme",
      undefined,
      { reason: "Reason" },
    );
    const info = discordFeedbackSend.mock.calls[0][2];
    expect(info.creatorName).toBe("A creator");
    expect(JSON.stringify(info)).not.toContain("secret@example.com");
  });
});

describe("shared feedback channel — when it must NOT post", () => {
  it("a REASONLESS reject posts nothing", async () => {
    seedHeldPost("post-4");
    seedDiscordIntegration();
    const res = await handleApprovalDecision(
      "post-4",
      null,
      "REJECTED",
      "brand-1",
      "Acme",
    );
    expect(res.success).toBe(true);
    expect(store.posts.get("post-4").status).toBe("REJECTED");
    expect(discordFeedbackSend).not.toHaveBeenCalled();
    expect(slackFeedbackSend).not.toHaveBeenCalled();
  });

  it("no feedbackChannelId configured (off by default) posts nothing", async () => {
    seedHeldPost("post-5");
    seedDiscordIntegration({ feedbackChannelId: null, feedbackChannelName: null });
    const res = await handleApprovalDecision(
      "post-5",
      null,
      "REJECTED",
      "brand-1",
      "Acme",
      undefined,
      { reason: "A real reason" },
    );
    expect(res.success).toBe(true);
    expect(discordFeedbackSend).not.toHaveBeenCalled();
    expect(slackFeedbackSend).not.toHaveBeenCalled();
  });

  it("an APPROVED decision posts nothing (even with a stray reason passed)", async () => {
    seedHeldPost("post-6");
    seedDiscordIntegration();
    const res = await handleApprovalDecision(
      "post-6",
      null,
      "APPROVED",
      "brand-1",
      "Acme",
      undefined,
      { reason: "should be ignored" },
    );
    expect(res.success).toBe(true);
    expect(discordFeedbackSend).not.toHaveBeenCalled();
  });

  it("a connection with a shared channel but NO bot token posts nothing (no crash)", async () => {
    seedHeldPost("post-7");
    seedDiscordIntegration({ botAccessToken: null });
    const res = await handleApprovalDecision(
      "post-7",
      null,
      "REJECTED",
      "brand-1",
      "Acme",
      undefined,
      { reason: "Reason" },
    );
    expect(res.success).toBe(true);
    expect(discordFeedbackSend).not.toHaveBeenCalled();
  });
});

describe("shared feedback channel — failure isolation + winner-only", () => {
  it("a provider send failure NEVER affects the decision", async () => {
    seedHeldPost("post-8");
    seedDiscordIntegration();
    discordFeedbackSend.mockRejectedValueOnce(new Error("Discord 500"));
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await handleApprovalDecision(
      "post-8",
      null,
      "REJECTED",
      "brand-1",
      "Acme",
      undefined,
      { reason: "still applies" },
    );

    expect(res.success).toBe(true);
    expect(store.posts.get("post-8").status).toBe("REJECTED");
    expect(store.posts.get("post-8").rejectionReason).toBe("still applies");
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it("a losing concurrent rejecter triggers NO second community post", async () => {
    seedHeldPost("post-9");
    seedDiscordIntegration();
    const first = await handleApprovalDecision(
      "post-9",
      null,
      "REJECTED",
      "brand-1",
      "Acme",
      undefined,
      { reason: "winner reason" },
    );
    const second = await handleApprovalDecision(
      "post-9",
      null,
      "REJECTED",
      "brand-2",
      "Mallory",
      undefined,
      { reason: "loser reason" },
    );
    expect(first.success).toBe(true);
    expect(second.success).toBe(false);
    expect(discordFeedbackSend).toHaveBeenCalledTimes(1);
    expect(discordFeedbackSend.mock.calls[0][2].reason).toBe("winner reason");
  });
});
