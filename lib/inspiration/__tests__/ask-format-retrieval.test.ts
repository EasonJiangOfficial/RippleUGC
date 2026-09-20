/**
 * Retrieval wiring for format-pattern asks — owner report 2026-09-19.
 *
 * Semantic search must embed a Hook: rewrite (not the request sentence).
 * The keyword fallback must match hook / transcript / format, not require
 * "three" or "website" in the caption. The scope note must not tell the
 * model the corpus missed those leftover words.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { searchTrendVideosMock } = vi.hoisted(() => ({
  searchTrendVideosMock: vi.fn(),
}));
vi.mock("@/lib/inspiration/search", () => ({
  searchTrendVideos: searchTrendVideosMock,
}));

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    publicCreatorVideo: { findMany: vi.fn() },
    trendingFormatExampleVideo: { findMany: vi.fn() },
    publicCreator: { findMany: vi.fn() },
    campaign: { findMany: vi.fn() },
    trendingFormat: { findMany: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { retrieveAskContext } from "@/lib/inspiration/ask";

const OWNER_VIDEO_ASK = "Give me 5 top three website videos";
const OWNER_HOOK = "These are the top three websites you should check out";
const OWNER_SCRIPT_ASK =
  `The script usually starts something similar to: "${OWNER_HOOK}"`;

beforeEach(() => {
  vi.clearAllMocks();
  searchTrendVideosMock.mockResolvedValue([]);
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
  prismaMock.trendingFormatExampleVideo.findMany.mockResolvedValue([]);
  prismaMock.publicCreator.findMany.mockResolvedValue([]);
  prismaMock.campaign.findMany.mockResolvedValue([]);
  prismaMock.trendingFormat.findMany.mockResolvedValue([]);
});

describe("format-pattern video retrieval", () => {
  it("embeds a Hook: rewrite and ranks by similarity, not view count", async () => {
    searchTrendVideosMock.mockResolvedValue([
      {
        id: "v1",
        nicheId: "n1",
        platform: "TIKTOK",
        creatorHandle: "listicle_alice",
        caption: "sites I use",
        hook: OWNER_HOOK,
        format: "Listicle / tips",
        thumbnailUrl: null,
        postUrl: "https://t/1",
        viewCount: 12_000,
        likeCount: 10,
        commentCount: 1,
        postedAt: new Date("2026-09-01"),
        similarity: 0.72,
      },
    ]);

    await retrieveAskContext(OWNER_VIDEO_ASK);

    expect(searchTrendVideosMock).toHaveBeenCalled();
    const [query, filters] = searchTrendVideosMock.mock.calls[0] as [
      string,
      { orderBy?: string },
    ];
    expect(query).toMatch(/^Hook:/);
    expect(query.toLowerCase()).toContain("top three website");
    expect(filters.orderBy).not.toBe("viewCount");
  });

  it("embeds a pasted script as the hook, not leftover keywords", async () => {
    searchTrendVideosMock.mockResolvedValue([]);
    await retrieveAskContext(OWNER_SCRIPT_ASK);

    const [query] = searchTrendVideosMock.mock.calls[0] as [string];
    expect(query).toContain(`Hook: ${OWNER_HOOK}`);
  });

  it("embeds a different described format the same way, not only listicles", async () => {
    searchTrendVideosMock.mockResolvedValue([]);
    await retrieveAskContext("Give me 5 POV first day of school videos");

    const [query, filters] = searchTrendVideosMock.mock.calls[0] as [
      string,
      { orderBy?: string },
    ];
    expect(query).toMatch(/^Hook:/);
    expect(query.toLowerCase()).toContain("pov first day of school");
    expect(filters.orderBy).not.toBe("viewCount");
  });

  it("keyword fallback matches hook/script/format, not caption 'three'", async () => {
    searchTrendVideosMock.mockResolvedValue([]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      {
        id: "pcv1",
        platformVideoId: "tt-1",
        caption: "save this",
        hook: OWNER_HOOK,
        format: "Listicle / tips",
        thumbnailUrl: null,
        postUrl: "https://t/pcv1",
        viewCount: 80_000,
        likeCount: 100,
        commentCount: 4,
        postedAt: new Date(),
        transcript: `${OWNER_HOOK}. First one is Notion.`,
        creator: { platform: "TIKTOK", username: "alice" },
      },
    ]);

    const ctx = await retrieveAskContext(OWNER_VIDEO_ASK);

    expect(prismaMock.publicCreatorVideo.findMany).toHaveBeenCalled();
    const where = prismaMock.publicCreatorVideo.findMany.mock.calls[0]![0]
      .where as { OR?: Array<Record<string, unknown>> };
    const or = where.OR ?? [];
    const haystack = JSON.stringify(or);
    expect(haystack).toMatch(/"hook"/);
    expect(haystack).toMatch(/"transcript"/);
    expect(haystack).toMatch(/"format"/);
    expect(haystack).not.toMatch(/"caption":\{"contains":"three"/);
    expect(ctx.scopeNote).not.toMatch(/"three"/);
    expect(ctx.scopeNote).not.toMatch(/"website"/);
    expect(ctx.scopeNote).toMatch(/HOOK|SCRIPT|format/i);
  });
});
