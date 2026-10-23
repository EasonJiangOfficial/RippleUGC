/**
 * deliverCreatorDigest — the daily rundown is TEXT ONLY.
 *
 * The summary-card attachment was removed on the owner's instruction ("remove
 * the graphic thing attached"). These tests pin that: no file part, no
 * embed.image, and the card renderer is never even reached — so the old
 * font-failure fallback (a blank PNG shipping silently) cannot come back.
 * Discord transport failures must still propagate so the worker releases its
 * send claim.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, sendDigestMessageMock, renderCardMock } = vi.hoisted(() => ({
  prismaMock: {
    creatorViewSnapshot: { findMany: vi.fn() },
    campaign: { findMany: vi.fn().mockResolvedValue([]) },
    scheduledPost: { count: vi.fn().mockResolvedValue(0) },
    creatorTrendAlert: { findMany: vi.fn().mockResolvedValue([]) },
  },
  sendDigestMessageMock: vi.fn(),
  renderCardMock: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/messaging/discord", () => ({
  sendDigestMessage: sendDigestMessageMock,
}));
vi.mock("@/lib/community/digest-card-image", () => ({
  renderDigestCardImage: renderCardMock,
}));

import {
  deliverCreatorDigest,
  type CreatorDigestData,
  type OrgDiscordConn,
} from "@/lib/community/discord-digest";

const conn: OrgDiscordConn = {
  messagingId: "m1",
  botToken: "bot-token",
  orgName: "User Generated Motion",
  isCommunity: true,
  guildId: "g1",
};

const data: CreatorDigestData = {
  creatorId: "c1",
  brandId: "b1",
  hasContent: true,
  totalViews: 12_400,
  viewsDelta: 812,
  viewPerformance: "up",
  videosYesterday: 2,
  dueToday: ["Film Phrasely slot 1"],
  overdueTodos: 0,
  openTodos: 1,
  weeklyGoalsDueToday: [],
  weeklyGoalsOverdue: 0,
  openWeeklyGoals: 0,
  roadmapDueToday: [],
  roadmapOverdue: [],
  wins: [{ title: "Views up", message: "Nice momentum" }],
  videosTodayByBrand: [
    {
      brandLabel: "Phrasely",
      accentColor: "#6366f1",
      totalDue: 3,
      campaigns: [{ name: "Main", color: "#6366f1", dueToday: 3, dailyTarget: 6 }],
    },
  ],
  income: { monthly: 1200, daily: 40 },
  roadmap: {
    itemsLeft: 4,
    overdue: 0,
    nextTitle: "Post daily for a week",
    currentStep: 2,
    totalSteps: 8,
  },
};

const NOW = new Date("2026-07-08T08:00:00.000Z");

beforeEach(() => {
  sendDigestMessageMock.mockReset().mockResolvedValue("msg1");
  renderCardMock.mockReset();
});

describe("deliverCreatorDigest", () => {
  it("sends the embed with NO attachment and NO embed image, and never renders a card", async () => {
    await deliverCreatorDigest(conn, "chan1", data, NOW);

    expect(sendDigestMessageMock).toHaveBeenCalledTimes(1);
    const [transport, embed, file] = sendDigestMessageMock.mock.calls[0];
    expect(transport).toEqual({ botAccessToken: "bot-token", channelId: "chan1" });
    expect(file).toBeUndefined();
    expect(embed.image).toBeUndefined();
    expect(renderCardMock).not.toHaveBeenCalled();
    // Nothing in the message may point at the old attachment either.
    expect(JSON.stringify(embed)).not.toContain("digest-card.png");
    expect(JSON.stringify(embed)).not.toContain("attachment://");
  });

  it("still carries the rundown content", async () => {
    await deliverCreatorDigest(conn, "chan1", data, NOW);
    const body = JSON.stringify(sendDigestMessageMock.mock.calls[0][1]);
    expect(body).toContain("Step 2 of 8");
    expect(body).toContain("$1,200");
    expect(body).toContain("$40");
    expect(body).toContain("3 of 6 left today");
  });

  it("still propagates Discord transport failures (worker must release its claim)", async () => {
    sendDigestMessageMock.mockRejectedValue(new Error("discord 500"));
    await expect(deliverCreatorDigest(conn, "chan1", data, NOW)).rejects.toThrow(
      "discord 500",
    );
  });
});
