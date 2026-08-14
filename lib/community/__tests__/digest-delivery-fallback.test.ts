import { beforeEach, describe, expect, it, vi } from "vitest";

// deliverCreatorDigest must NEVER let a broken card image kill (or blank) the
// digest: a render failure falls back to the text-only embed, while a Discord
// transport failure still propagates so the worker releases its send claim.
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
  it("attaches the card image when it renders", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    renderCardMock.mockResolvedValue(png);

    await deliverCreatorDigest(conn, "chan1", data, NOW);

    expect(sendDigestMessageMock).toHaveBeenCalledTimes(1);
    const [transport, embed, file] = sendDigestMessageMock.mock.calls[0];
    expect(transport).toEqual({ botAccessToken: "bot-token", channelId: "chan1" });
    expect(embed.image).toEqual({ url: "attachment://digest-card.png" });
    expect(file).toEqual({
      filename: "digest-card.png",
      bytes: png,
      contentType: "image/png",
    });
  });

  it("sends the TEXT-ONLY digest (no attachment, no embed image) when the card render fails", async () => {
    renderCardMock.mockRejectedValue(
      new Error("digest card font load failed: cannot resolve @fontsource/inter"),
    );
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      deliverCreatorDigest(conn, "chan1", data, NOW),
    ).resolves.toBeUndefined();

    expect(sendDigestMessageMock).toHaveBeenCalledTimes(1);
    const [transport, embed, file] = sendDigestMessageMock.mock.calls[0];
    expect(transport).toEqual({ botAccessToken: "bot-token", channelId: "chan1" });
    // No blank/broken image may ever ship: no attachment AND no image url.
    expect(file).toBeUndefined();
    expect(embed.image).toBeUndefined();
    // The embed still carries the digest content.
    expect(JSON.stringify(embed)).toContain("+812");
    // And the failure is loud, not swallowed.
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("summary-card render failed for creator c1"),
      expect.stringContaining("font load failed"),
    );
    errorSpy.mockRestore();
  });

  it("still propagates Discord transport failures (worker must release its claim)", async () => {
    renderCardMock.mockResolvedValue(new Uint8Array([1, 2, 3]));
    sendDigestMessageMock.mockRejectedValue(new Error("discord 500"));

    await expect(deliverCreatorDigest(conn, "chan1", data, NOW)).rejects.toThrow(
      "discord 500",
    );
  });

  it("propagates transport failure on the text-only fallback path too", async () => {
    renderCardMock.mockRejectedValue(new Error("font kaput"));
    sendDigestMessageMock.mockRejectedValue(new Error("discord 502"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(deliverCreatorDigest(conn, "chan1", data, NOW)).rejects.toThrow(
      "discord 502",
    );
    errorSpy.mockRestore();
  });
});
