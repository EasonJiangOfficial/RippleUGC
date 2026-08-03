/**
 * `listNicheInspirationVideos` — the picker's "Niche" tab listing
 * (lib/inspiration/videos-list.ts).
 *
 * What is pinned here:
 *   1. "In this niche" is the EXISTING pair of columns, not a new definition:
 *      `TrendVideo.nicheId` for the niche-wide corpus and
 *      `PublicCreator.popularNicheId` for creator-scoped rows — the same pair
 *      `loadNicheViralPoolVideos` (lib/ultra/script-drop.ts) reads.
 *   2. BOTH source tables are scoped. Scoping only one would silently leak
 *      every video of the other kind into a tab that claims to be niche-only.
 *   3. The unscoped listing that "All" serves is untouched — no `nicheId`, no
 *      `creator` clause, byte-identical to before.
 *   4. Nothing on this path WRITES a niche, so a manually-set
 *      `popularNicheId` (`hasManuallySetNiche`) cannot be clobbered by
 *      browsing the tab.
 *
 * Both tables are reached only through prisma.findMany, which is mocked — no
 * DB required.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    trendVideo: { findMany: vi.fn(), update: vi.fn() },
    publicCreatorVideo: { findMany: vi.fn(), update: vi.fn() },
    publicCreator: { update: vi.fn(), updateMany: vi.fn() },
    $queryRaw: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import {
  listNicheInspirationVideos,
  listInspirationVideos,
} from "@/lib/inspiration/videos-list";

const NICHE = "niche-fitness";

function trendRow(id: string, createdAt: Date) {
  return {
    id,
    caption: `trend ${id}`,
    thumbnailUrl: `https://cdn/${id}.jpg`,
    mediaUrl: `https://t/${id}.mp4`,
    platform: "TIKTOK",
    createdAt,
    postedAt: createdAt,
    viewCount: 10,
    likeCount: 1,
    creatorHandle: `handle-${id}`,
    postUrl: `https://www.tiktok.com/@x/video/${id}`,
  };
}

function pcvRow(id: string, createdAt: Date) {
  return {
    id,
    caption: `pcv ${id}`,
    thumbnailUrl: `https://cdn/${id}.jpg`,
    mediaUrl: `https://p/${id}.mp4`,
    createdAt,
    postedAt: createdAt,
    viewCount: 5,
    likeCount: 1,
    creator: { platform: "INSTAGRAM", username: `user-${id}` },
    postUrl: `https://www.instagram.com/reel/${id}/`,
  };
}

/** The `where` the mocked findMany was called with. */
function whereOf(mock: ReturnType<typeof vi.fn>): Record<string, unknown> {
  return (mock.mock.calls[0]?.[0] as { where: Record<string, unknown> }).where;
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.trendVideo.findMany.mockResolvedValue([]);
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
  prismaMock.$queryRaw.mockResolvedValue([{ id: "__gate-open__" }]);
});

describe("listNicheInspirationVideos — scopes BOTH source tables to the niche", () => {
  it("filters TrendVideo on nicheId and PublicCreatorVideo on creator.popularNicheId", async () => {
    await listNicheInspirationVideos({ nicheId: NICHE });

    expect(prismaMock.trendVideo.findMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.publicCreatorVideo.findMany).toHaveBeenCalledTimes(1);

    // The niche-wide corpus carries the column on the row itself.
    expect(whereOf(prismaMock.trendVideo.findMany)).toMatchObject({
      nicheId: NICHE,
    });
    // Creator-scoped rows inherit their creator's niche.
    expect(whereOf(prismaMock.publicCreatorVideo.findMany)).toMatchObject({
      creator: { popularNicheId: NICHE },
    });
  });

  it("keeps the alive-thumbnail guard alongside the niche scope", async () => {
    await listNicheInspirationVideos({ nicheId: NICHE });

    for (const mock of [
      prismaMock.trendVideo.findMany,
      prismaMock.publicCreatorVideo.findMany,
    ]) {
      expect(whereOf(mock)).toMatchObject({
        thumbnailDeadAt: null,
        thumbnailUrl: { not: null },
      });
    }
  });

  it("returns both sources' rows, normalised into catalogue cards", async () => {
    prismaMock.trendVideo.findMany.mockResolvedValue([
      trendRow("t1", new Date("2026-07-26T10:00:00.000Z")),
    ]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      pcvRow("p1", new Date("2026-07-25T10:00:00.000Z")),
    ]);

    const page = await listNicheInspirationVideos({ nicheId: NICHE });

    expect(page.items.map((i) => i.id).sort()).toEqual(["p1", "t1"]);
    expect(page.items.map((i) => i.type).sort()).toEqual([
      "PUBLIC_CREATOR_VIDEO",
      "TREND_VIDEO",
    ]);
  });

  it("never writes a niche — browsing cannot clobber a manually-set one", async () => {
    await listNicheInspirationVideos({ nicheId: NICHE });

    expect(prismaMock.publicCreator.update).not.toHaveBeenCalled();
    expect(prismaMock.publicCreator.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.trendVideo.update).not.toHaveBeenCalled();
    expect(prismaMock.publicCreatorVideo.update).not.toHaveBeenCalled();
  });
});

describe("the unscoped listing is untouched", () => {
  it('"All" sends no niche clause on either table', async () => {
    await listInspirationVideos({ type: "all" });

    const trendWhere = whereOf(prismaMock.trendVideo.findMany);
    const pcvWhere = whereOf(prismaMock.publicCreatorVideo.findMany);

    expect(trendWhere).not.toHaveProperty("nicheId");
    expect(pcvWhere).not.toHaveProperty("creator");
    // And the guard that WAS there is still the whole clause.
    expect(trendWhere).toEqual({
      thumbnailDeadAt: null,
      thumbnailUrl: { not: null },
    });
    expect(pcvWhere).toEqual({
      thumbnailDeadAt: null,
      thumbnailUrl: { not: null },
    });
  });
});
