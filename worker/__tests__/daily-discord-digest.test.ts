import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock prisma, the Discord transport, and the digest lib's DB-touching helpers,
// keeping dayIndex/formatDigestEmbed real — so these tests exercise the worker's
// ORCHESTRATION (claim-before-send idempotency, snapshot timing, per-member
// isolation, fair-cap counting).
const { prismaMock, deliverMock, buildMock, resolveConnMock, resolveChanMock } =
  vi.hoisted(() => ({
    prismaMock: {
      brandMembership: { findMany: vi.fn(), updateMany: vi.fn() },
      creatorViewSnapshot: { upsert: vi.fn() },
    },
    deliverMock: vi.fn(),
    buildMock: vi.fn(),
    resolveConnMock: vi.fn(),
    resolveChanMock: vi.fn(),
  }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

vi.mock("@/lib/community/discord-digest", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/community/discord-digest")>()),
  buildCreatorDigest: buildMock,
  deliverCreatorDigest: deliverMock,
  prepareCreatorForDigest: vi.fn().mockResolvedValue(undefined),
  resolveOrgDiscordConnection: resolveConnMock,
  resolveDigestChannelId: resolveChanMock,
}));

import { runDailyDiscordDigest } from "@/worker/daily-discord-digest";
import { dayIndex } from "@/lib/community/discord-digest";

const NOW = new Date("2026-07-01T08:00:00.000Z");
const TODAY = dayIndex(NOW);
const CONN = { messagingId: "m1", botToken: "tok", orgName: "Acme", isCommunity: true };

function digest(hasContent: boolean, totalViews = 1000) {
  return {
    creatorId: "c",
    brandId: "b",
    hasContent,
    totalViews,
    viewsDelta: null,
    videosYesterday: 0,
    dueToday: [] as string[],
    overdueTodos: 0,
    openTodos: 0,
    roadmapDueToday: [],
    roadmapOverdue: [],
    wins: [],
    videosTodayByBrand: [],
    roadmap: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  resolveConnMock.mockResolvedValue(CONN);
  resolveChanMock.mockResolvedValue("chan1");
  buildMock.mockResolvedValue(digest(true));
  deliverMock.mockResolvedValue("msg1");
  prismaMock.creatorViewSnapshot.upsert.mockResolvedValue({});
  prismaMock.brandMembership.updateMany.mockResolvedValue({ count: 1 }); // claim wins
  prismaMock.brandMembership.findMany.mockResolvedValue([
    { brandId: "b", creatorId: "c1", discordDigestSentDay: null },
  ]);
});

describe("runDailyDiscordDigest", () => {
  it("claims, sends, then snapshots today's views for a member with content", async () => {
    const s = await runDailyDiscordDigest(NOW);
    expect(deliverMock).toHaveBeenCalledTimes(1);
    // claim stamps the sent-day BEFORE sending
    expect(prismaMock.brandMembership.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ brandId: "b", creatorId: "c1" }),
        data: { discordDigestSentDay: TODAY },
      }),
    );
    // snapshot happens AFTER the send
    expect(prismaMock.creatorViewSnapshot.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { creatorId_day: { creatorId: "c1", day: TODAY } },
        create: expect.objectContaining({ totalViews: 1000, day: TODAY }),
        update: { totalViews: 1000 },
      }),
    );
    expect(s).toEqual({ sent: 1, skipped: 0, errors: 0 });
  });

  it("is idempotent: a member already sent today is skipped (no claim / send / snapshot)", async () => {
    prismaMock.brandMembership.findMany.mockResolvedValue([
      { brandId: "b", creatorId: "c1", discordDigestSentDay: TODAY },
    ]);
    const s = await runDailyDiscordDigest(NOW);
    expect(deliverMock).not.toHaveBeenCalled();
    expect(prismaMock.brandMembership.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.creatorViewSnapshot.upsert).not.toHaveBeenCalled();
    expect(s).toEqual({ sent: 0, skipped: 1, errors: 0 });
  });

  it("does NOT double-send when a concurrent tick won the claim", async () => {
    prismaMock.brandMembership.updateMany.mockResolvedValue({ count: 0 }); // lost the claim
    const s = await runDailyDiscordDigest(NOW);
    expect(deliverMock).not.toHaveBeenCalled();
    expect(prismaMock.creatorViewSnapshot.upsert).not.toHaveBeenCalled();
    expect(s).toEqual({ sent: 0, skipped: 1, errors: 0 });
  });

  it("advances the baseline but does NOT send on a quiet day (nothing to report)", async () => {
    buildMock.mockResolvedValue(digest(false, 500));
    const s = await runDailyDiscordDigest(NOW);
    expect(prismaMock.creatorViewSnapshot.upsert).toHaveBeenCalledTimes(1);
    expect(deliverMock).not.toHaveBeenCalled();
    expect(prismaMock.brandMembership.updateMany).not.toHaveBeenCalled();
    expect(s).toEqual({ sent: 0, skipped: 1, errors: 0 });
  });

  it("leaves the baseline + marker untouched when no channel resolves (retries later)", async () => {
    resolveChanMock.mockResolvedValue(null);
    const s = await runDailyDiscordDigest(NOW);
    expect(prismaMock.creatorViewSnapshot.upsert).not.toHaveBeenCalled();
    expect(prismaMock.brandMembership.updateMany).not.toHaveBeenCalled();
    expect(deliverMock).not.toHaveBeenCalled();
    expect(s).toEqual({ sent: 0, skipped: 1, errors: 0 });
  });

  it("skips the whole org when Discord isn't connected (no claim / snapshot)", async () => {
    resolveConnMock.mockResolvedValue(null);
    const s = await runDailyDiscordDigest(NOW);
    expect(prismaMock.creatorViewSnapshot.upsert).not.toHaveBeenCalled();
    expect(prismaMock.brandMembership.updateMany).not.toHaveBeenCalled();
    expect(deliverMock).not.toHaveBeenCalled();
    expect(s).toEqual({ sent: 0, skipped: 1, errors: 0 });
  });

  it("isolates a per-member send failure: it releases the claim, errors, and the other still sends", async () => {
    prismaMock.brandMembership.findMany.mockResolvedValue([
      { brandId: "b", creatorId: "c1", discordDigestSentDay: null },
      { brandId: "b", creatorId: "c2", discordDigestSentDay: null },
    ]);
    deliverMock.mockRejectedValueOnce(new Error("discord 500")).mockResolvedValue("msg2");
    const s = await runDailyDiscordDigest(NOW);
    expect(s.sent).toBe(1);
    expect(s.errors).toBe(1);
    // Only the successful member advanced its baseline.
    expect(prismaMock.creatorViewSnapshot.upsert).toHaveBeenCalledTimes(1);
    // c1: claim + release; c2: claim → 3 updateMany calls total.
    expect(prismaMock.brandMembership.updateMany).toHaveBeenCalledTimes(3);
    // The failed member's claim was released (reset to null).
    expect(prismaMock.brandMembership.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { brandId: "b", creatorId: "c1", discordDigestSentDay: TODAY },
        data: { discordDigestSentDay: null },
      }),
    );
  });

  it("brand org: scopes the digest and sends WITHOUT touching the snapshot", async () => {
    resolveConnMock.mockResolvedValue({ ...CONN, isCommunity: false });
    const s = await runDailyDiscordDigest(NOW);
    expect(buildMock).toHaveBeenCalledWith(expect.objectContaining({ scopeBrandId: "b" }));
    expect(deliverMock).toHaveBeenCalledTimes(1);
    expect(prismaMock.creatorViewSnapshot.upsert).not.toHaveBeenCalled(); // no delta for brands
    expect(s).toEqual({ sent: 1, skipped: 0, errors: 0 });
  });

  it("returns zeroes when no members have the digest enabled", async () => {
    prismaMock.brandMembership.findMany.mockResolvedValue([]);
    const s = await runDailyDiscordDigest(NOW);
    expect(s).toEqual({ sent: 0, skipped: 0, errors: 0 });
    expect(resolveConnMock).not.toHaveBeenCalled();
  });
});
