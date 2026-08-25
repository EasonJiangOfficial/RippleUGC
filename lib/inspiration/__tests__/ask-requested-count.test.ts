/**
 * "Find me 12 videos" must retrieve TWELVE — or say why it did not.
 *
 * `RETRIEVAL_K = 8` was a hard pin on every ask, so a question that named its
 * own number got eight and no indication the number had been changed. That is
 * the same class of defect as ./ask-time-phrasings.test.ts guards: the system
 * quietly does less than was asked and reports success.
 *
 * The rule this file pins:
 *   - a stated count DRIVES retrieval, up to {@link ASK_MAX_REQUESTED_COUNT};
 *   - a count above the ceiling is honoured to the ceiling and DECLARED in the
 *     scope note, so the answer states the limit instead of hiding it;
 *   - a question with no count retrieves exactly as it always did.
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

import {
  retrieveAskContext,
  RETRIEVAL_K,
  CREATOR_RETRIEVAL_K,
} from "@/lib/inspiration/ask";
import {
  parseAskRequestedCount,
  ASK_MAX_REQUESTED_COUNT,
} from "@/lib/inspiration/ask-intent";

beforeEach(() => {
  vi.clearAllMocks();
  searchTrendVideosMock.mockResolvedValue([]);
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
  prismaMock.trendingFormatExampleVideo.findMany.mockResolvedValue([]);
  prismaMock.publicCreator.findMany.mockResolvedValue([]);
  prismaMock.campaign.findMany.mockResolvedValue([]);
  prismaMock.trendingFormat.findMany.mockResolvedValue([]);
});

describe("parseAskRequestedCount", () => {
  it.each([
    ["find me 12 videos", 12],
    ["show me 3 creators", 3],
    ["give me twenty hooks", 20],
    ["can you pull the top 10 reels", 10],
    ["I want five script examples", 5],
    ["list 6 formats for skincare", 6],
  ])("reads the count out of %s", (question, requested) => {
    expect(parseAskRequestedCount(question)).toMatchObject({
      requested,
      resolved: requested,
      clamped: false,
    });
  });

  it("clamps an unreasonable count and flags that it did", () => {
    expect(parseAskRequestedCount("find me 200 videos")).toEqual({
      requested: 200,
      resolved: ASK_MAX_REQUESTED_COUNT,
      clamped: true,
    });
  });

  /**
   * The counts that are NOT counts. A number in front of a time unit is a
   * SPAN (./ask-time.ts owns it) and a number in front of a duration is a
   * video length — reading either as "how many to retrieve" would be the
   * mirror of the bug this file fixes.
   */
  it.each([
    "what's been trending in the last 2 weeks",
    "hooks that work in the first 3 seconds",
    "what are the best skincare hooks",
    "who is blowing up right now",
  ])("finds no count in %s", (question) => {
    expect(parseAskRequestedCount(question)).toBeNull();
  });
});

describe("retrieveAskContext honours a stated count", () => {
  const limitOf = () =>
    (searchTrendVideosMock.mock.calls[0]?.[1] as { limit: number }).limit;

  it("retrieves the number the question asked for", async () => {
    await retrieveAskContext("find me 12 videos");
    expect(limitOf()).toBe(12);
  });

  it("retrieves the historical top-K when no count is stated", async () => {
    await retrieveAskContext("what hooks are working");
    expect(limitOf()).toBe(RETRIEVAL_K);
  });

  it("drives the CREATOR path from the same count", async () => {
    await retrieveAskContext("show me 12 creators");
    expect(prismaMock.publicCreator.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 12 }),
    );
  });

  it("leaves the creator path at its own default with no count", async () => {
    await retrieveAskContext("who is worth following");
    expect(prismaMock.publicCreator.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: CREATOR_RETRIEVAL_K }),
    );
  });

  /**
   * ⛳ THE CEILING IS STATED, NOT HIDDEN. A silent clip is the bug; a clip the
   * answer announces is a limit. The note reaches the model through
   * `scopeNote`, which is what the prompt is built from.
   */
  it("declares the ceiling in the scope note when it binds", async () => {
    searchTrendVideosMock.mockResolvedValue(
      Array.from({ length: ASK_MAX_REQUESTED_COUNT }, (_, i) => ({
        id: `v${i}`,
        platform: "TIKTOK",
        creatorHandle: "alice",
        caption: "c",
        hook: "h",
        format: "f",
        thumbnailUrl: null,
        postUrl: `https://t/${i}`,
        viewCount: 1,
        likeCount: 1,
        similarity: 0.9,
        postedAt: new Date("2026-08-19T00:00:00.000Z"),
        transcript: null,
      })),
    );
    const ctx = await retrieveAskContext("find me 60 videos");
    expect(searchTrendVideosMock.mock.calls[0]?.[1]).toMatchObject({
      limit: ASK_MAX_REQUESTED_COUNT,
    });
    expect(ctx.scopeNote).toContain("60");
    expect(ctx.scopeNote).toContain(String(ASK_MAX_REQUESTED_COUNT));
  });

  it("says nothing about a ceiling that did not bind", async () => {
    const ctx = await retrieveAskContext("find me 6 videos");
    expect(ctx.scopeNote ?? "").not.toContain("capped");
  });
});
