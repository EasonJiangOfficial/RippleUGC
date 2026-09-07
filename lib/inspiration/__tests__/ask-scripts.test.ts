/**
 * Script retrieval — the engine behind "Pull the scripts".
 *
 * The gap this closes: every existing Ask retrieval path returns `format` /
 * `hook` / a 300-char caption and NEVER the transcript (see
 * `formatVideoBlock` in lib/inspiration/ask.ts), so a research agent asked for
 * scripts could only ever hand back hooks. These tests pin the opposite: rows
 * come back WITH their spoken words, excerpted deterministically, and every
 * cap or shortfall is stated on the outcome rather than applied silently.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    trendVideo: { findMany: vi.fn() },
    publicCreatorVideo: { findMany: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import {
  findScripts,
  excerptScript,
  MAX_ASK_SCRIPT_RESULTS,
  ASK_SCRIPT_EXCERPT_CHARS,
} from "@/lib/inspiration/ask-scripts";

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.trendVideo.findMany.mockResolvedValue([]);
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
});

const trendRow = (over: Record<string, unknown> = {}) => ({
  id: "tv1",
  platform: "TIKTOK",
  creatorHandle: "someone",
  caption: "a caption",
  hook: "stop scrolling",
  format: "talking head",
  thumbnailUrl: null,
  postUrl: "https://tiktok.com/@someone/video/1",
  viewCount: 5000,
  likeCount: 100,
  postedAt: new Date("2026-08-01T00:00:00Z"),
  transcript: "stop scrolling if you want more clients this month",
  ...over,
});

const publicRow = (over: Record<string, unknown> = {}) => ({
  id: "pcv1",
  caption: "another caption",
  hook: "here is the thing",
  format: "voiceover",
  thumbnailUrl: null,
  postUrl: "https://instagram.com/p/abc",
  viewCount: 9000,
  likeCount: 300,
  postedAt: new Date("2026-08-02T00:00:00Z"),
  transcript: "here is the thing nobody tells you about cold email",
  creator: { platform: "INSTAGRAM", username: "otherone" },
  ...over,
});

describe("findScripts returns the actual script, not just the hook", () => {
  it("carries each row's transcript through to the caller", async () => {
    prismaMock.trendVideo.findMany.mockResolvedValue([trendRow()]);

    const outcome = await findScripts({});

    expect(outcome.items).toHaveLength(1);
    expect(outcome.items[0].transcript).toBe(
      "stop scrolling if you want more clients this month",
    );
    // The pre-existing context blocks stop at hook/format/caption — a script
    // result that only repeated those would be the bug, not the feature.
    expect(outcome.items[0].hook).toBe("stop scrolling");
    expect(outcome.items[0].transcript).not.toBe(outcome.items[0].hook);
  });

  it("tags each row with the corpus it came from, using AskCitationSource names", async () => {
    prismaMock.trendVideo.findMany.mockResolvedValue([trendRow()]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([publicRow()]);

    const outcome = await findScripts({});

    const bySource = Object.fromEntries(
      outcome.items.map((i) => [i.source, i.id]),
    );
    expect(bySource).toEqual({ TREND_VIDEO: "tv1", PUBLIC_CREATOR_VIDEO: "pcv1" });
  });

  it("lifts platform and handle off the joined creator for PublicCreatorVideo", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([publicRow()]);

    const [item] = (await findScripts({})).items;

    expect(item.platform).toBe("INSTAGRAM");
    expect(item.creatorHandle).toBe("otherone");
  });

  it("merges both corpora and ranks the whole set by view count", async () => {
    prismaMock.trendVideo.findMany.mockResolvedValue([
      trendRow({ id: "tv-big", viewCount: 100_000 }),
      trendRow({ id: "tv-small", viewCount: 10 }),
    ]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      publicRow({ id: "pcv-mid", viewCount: 5_000 }),
    ]);

    const outcome = await findScripts({});

    expect(outcome.items.map((i) => i.id)).toEqual([
      "tv-big",
      "pcv-mid",
      "tv-small",
    ]);
  });

  it("drops a row whose transcript is present but blank", async () => {
    prismaMock.trendVideo.findMany.mockResolvedValue([
      trendRow({ id: "blank", transcript: "   " }),
      trendRow({ id: "real" }),
    ]);

    const outcome = await findScripts({});

    expect(outcome.items.map((i) => i.id)).toEqual(["real"]);
  });
});

describe("the caps are stated, never silent", () => {
  it("honours an over-large request by capping it and saying so", async () => {
    prismaMock.trendVideo.findMany.mockResolvedValue(
      Array.from({ length: 40 }, (_, i) =>
        trendRow({ id: `tv${i}`, viewCount: 1000 - i }),
      ),
    );

    const outcome = await findScripts({ limit: 500 });

    // Not refused — answered, at the cap, with the cap on the record.
    expect(outcome.items).toHaveLength(MAX_ASK_SCRIPT_RESULTS);
    expect(outcome.requestedLimit).toBe(500);
    expect(outcome.appliedLimit).toBe(MAX_ASK_SCRIPT_RESULTS);
  });

  it("lets a caller who asked for 25 and got 9 see the shortfall", async () => {
    prismaMock.trendVideo.findMany.mockResolvedValue(
      Array.from({ length: 9 }, (_, i) => trendRow({ id: `tv${i}` })),
    );

    const outcome = await findScripts({ limit: 25 });

    expect(outcome.items).toHaveLength(9);
    expect(outcome.requestedLimit).toBe(25);
    expect(outcome.appliedLimit).toBe(25);
    // Shortfall is `items.length < appliedLimit` — one comparison, no second
    // reporting channel.
    expect(outcome.items.length).toBeLessThan(outcome.appliedLimit);
  });

  it("reports an uncapped request unchanged", async () => {
    const outcome = await findScripts({ limit: 5 });
    expect(outcome.requestedLimit).toBe(5);
    expect(outcome.appliedLimit).toBe(5);
  });
});

describe("excerpting is deterministic", () => {
  it("leaves a short transcript exactly as it was", () => {
    const short = "three words here";
    expect(excerptScript(short)).toEqual({ text: short, truncated: false });
  });

  it("gives byte-identical output for the same input every time", () => {
    const long = "word ".repeat(2000);
    const a = excerptScript(long);
    const b = excerptScript(long);
    expect(a).toEqual(b);
    expect(a.text.length).toBeLessThanOrEqual(ASK_SCRIPT_EXCERPT_CHARS);
    expect(a.truncated).toBe(true);
    // Prefix, not a sample: the same question must not get a different slice.
    expect(long.startsWith(a.text)).toBe(true);
  });

  it("cuts a transcript with no whitespace at all", () => {
    const wall = "x".repeat(5000);
    const out = excerptScript(wall);
    expect(out.text).toHaveLength(ASK_SCRIPT_EXCERPT_CHARS);
    expect(out.truncated).toBe(true);
  });

  it("marks a row whose transcript was cut", async () => {
    prismaMock.trendVideo.findMany.mockResolvedValue([
      trendRow({ transcript: "word ".repeat(2000) }),
    ]);

    const [item] = (await findScripts({})).items;

    expect(item.transcriptTruncated).toBe(true);
    // 10,000 chars less the trailing space the mapper trims off.
    expect(item.transcriptLength).toBe(9_999);
    expect(item.transcript!.length).toBeLessThanOrEqual(ASK_SCRIPT_EXCERPT_CHARS);
  });
});

describe("filters reach the database, not a post-filter", () => {
  it("requires a transcript by default", async () => {
    await findScripts({});
    const tvWhere = prismaMock.trendVideo.findMany.mock.calls[0][0].where;
    const pcvWhere =
      prismaMock.publicCreatorVideo.findMany.mock.calls[0][0].where;
    expect(tvWhere.transcript).toEqual({ not: null });
    expect(pcvWhere.transcript).toEqual({ not: null });
  });

  it("drops the transcript predicate when the caller opts out", async () => {
    await findScripts({ hasTranscript: false });
    const tvWhere = prismaMock.trendVideo.findMany.mock.calls[0][0].where;
    expect(tvWhere.transcript).toBeUndefined();
  });

  it("matches creator handles exactly, canonicalising the input", async () => {
    await findScripts({ creatorHandles: ["@LJ_Tradez", " someone "] });

    const tvWhere = prismaMock.trendVideo.findMany.mock.calls[0][0].where;
    const pcvWhere =
      prismaMock.publicCreatorVideo.findMany.mock.calls[0][0].where;
    // TrendVideo.creatorHandle carries no canonical-form guarantee, so it is
    // matched case-insensitively; PublicCreator.username IS canonical.
    expect(tvWhere.creatorHandle).toEqual({
      in: ["lj_tradez", "someone"],
      mode: "insensitive",
    });
    expect(pcvWhere.creator.username).toEqual({ in: ["lj_tradez", "someone"] });
  });

  it("does not require popularity once a handle is named", async () => {
    await findScripts({ creatorHandles: ["someone"] });
    const pcvWhere =
      prismaMock.publicCreatorVideo.findMany.mock.calls[0][0].where;
    expect(pcvWhere.creator.isPopular).toBeUndefined();
  });

  it("scopes an unhandled request to the popular corpus", async () => {
    await findScripts({});
    const pcvWhere =
      prismaMock.publicCreatorVideo.findMany.mock.calls[0][0].where;
    expect(pcvWhere.creator.isPopular).toBe(true);
  });

  it("passes niche, platform and the posted-at window down", async () => {
    const after = new Date("2026-07-01T00:00:00Z");
    const before = new Date("2026-08-01T00:00:00Z");
    await findScripts({
      nicheId: "niche-1",
      platform: "TIKTOK",
      postedAfter: after,
      postedBefore: before,
    });

    const tvWhere = prismaMock.trendVideo.findMany.mock.calls[0][0].where;
    expect(tvWhere.nicheId).toBe("niche-1");
    expect(tvWhere.platform).toBe("TIKTOK");
    expect(tvWhere.postedAt).toEqual({ gte: after, lt: before });

    const pcvWhere =
      prismaMock.publicCreatorVideo.findMany.mock.calls[0][0].where;
    // PublicCreatorVideo has no nicheId of its own — the niche lives on the
    // creator (`popularNicheId`), same as every other PCV retrieval path.
    expect(pcvWhere.creator.popularNicheId).toBe("niche-1");
    expect(pcvWhere.creator.platform).toBe("TIKTOK");
    expect(pcvWhere.postedAt).toEqual({ gte: after, lt: before });
  });

  it("excludes rows confirmed permanently dead", async () => {
    await findScripts({});
    expect(
      prismaMock.trendVideo.findMany.mock.calls[0][0].where.thumbnailDeadAt,
    ).toBeNull();
    expect(
      prismaMock.publicCreatorVideo.findMany.mock.calls[0][0].where
        .thumbnailDeadAt,
    ).toBeNull();
  });
});
