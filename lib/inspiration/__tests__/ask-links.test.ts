/**
 * Tests for lib/inspiration/ask-links.ts — user-provided video links for the
 * Ask research agent: URL detection, the corpus-hit shortcut, the shared ASR
 * daily-budget gate, per-link failure isolation, and prompt-block rendering.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ReferenceVideoType } from "@prisma/client";

// ─── Prisma mock ────────────────────────────────────────────────────────────
const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    publicCreatorVideo: { findUniqueOrThrow: vi.fn() },
    trendVideo: { findUniqueOrThrow: vi.fn(), update: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

// ask-links resolves pasted links through lib/posts/reference-from-url, which
// now auto-enqueues phase-2 enrichment. Stub the queue so this suite never
// opens a real Redis connection.
vi.mock("@/lib/queue", () => ({
  popularCreatorEnrichQueue: { add: vi.fn(async () => ({ id: "job" })) },
}));

// ─── reference-from-url mock (resolvePublicCreatorVideoFromUrl) ───────────
const {
  resolvePublicCreatorVideoFromUrlMock,
  InvalidReferenceUrlError,
  ReferenceScrapeError,
} = vi.hoisted(() => {
  class InvalidReferenceUrlError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "InvalidReferenceUrlError";
    }
  }
  class ReferenceScrapeError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "ReferenceScrapeError";
    }
  }
  return {
    resolvePublicCreatorVideoFromUrlMock: vi.fn(),
    InvalidReferenceUrlError,
    ReferenceScrapeError,
  };
});
vi.mock("@/lib/posts/reference-from-url", () => ({
  resolvePublicCreatorVideoFromUrl: resolvePublicCreatorVideoFromUrlMock,
  InvalidReferenceUrlError,
  ReferenceScrapeError,
}));

// ─── transcription mocks ────────────────────────────────────────────────────
const { transcribeFromMediaMock } = vi.hoisted(() => ({
  transcribeFromMediaMock: vi.fn(),
}));
vi.mock("@/lib/transcription", () => ({
  transcribeFromMedia: transcribeFromMediaMock,
}));

const { hasAsrKeyMock, transcribeFromUrlWithOutcomeMock } = vi.hoisted(() => ({
  hasAsrKeyMock: vi.fn(() => true),
  transcribeFromUrlWithOutcomeMock: vi.fn(),
}));
vi.mock("@/lib/inspiration/transcribe", () => ({
  hasAsrKey: hasAsrKeyMock,
  transcribeFromUrlWithOutcome: transcribeFromUrlWithOutcomeMock,
}));

// ─── ASR budget mock ─────────────────────────────────────────────────────────
const { reserveDailyAsrBudgetMock } = vi.hoisted(() => ({
  reserveDailyAsrBudgetMock: vi.fn(),
}));
vi.mock("@/lib/inspiration/asr-budget", () => ({
  reserveDailyAsrBudget: reserveDailyAsrBudgetMock,
  NOMINAL_ASR_SEC: 60,
}));

import {
  extractVideoUrls,
  resolveUserVideoLinks,
  formatUserVideoBlock,
  buildLinkNote,
  userVideoCitations,
  MAX_ASK_VIDEO_LINKS,
  ASR_BUDGET_EXHAUSTED_MESSAGE,
  type UserVideoItem,
} from "@/lib/inspiration/ask-links";

function allowedReservation() {
  return {
    allowed: true,
    release: vi.fn(async () => {}),
    reconcile: vi.fn(async () => {}),
  };
}
function deniedReservation() {
  return {
    allowed: false,
    release: vi.fn(async () => {}),
    reconcile: vi.fn(async () => {}),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  hasAsrKeyMock.mockReturnValue(true);
  reserveDailyAsrBudgetMock.mockResolvedValue(allowedReservation());
});

// ─── extractVideoUrls ───────────────────────────────────────────────────────

describe("extractVideoUrls", () => {
  it.each([
    ["TikTok full URL", "https://www.tiktok.com/@user/video/7123456789012345678"],
    ["TikTok short link (vm.)", "https://vm.tiktok.com/ZMabc123/"],
    ["TikTok short link (vt.)", "https://vt.tiktok.com/ZMxyz789/"],
    ["Instagram reel", "https://www.instagram.com/reel/ABC123xyz/"],
    ["Instagram post", "https://www.instagram.com/p/ABC123xyz/"],
    ["YouTube watch", "https://www.youtube.com/watch?v=dQw4w9WgXcQ"],
    ["YouTube short link", "https://youtu.be/dQw4w9WgXcQ"],
    ["YouTube shorts", "https://www.youtube.com/shorts/dQw4w9WgXcQ"],
  ])("detects a %s", (_label, url) => {
    const { urls } = extractVideoUrls(`check this out ${url} what do you think`);
    expect(urls).toEqual([url]);
  });

  it("ignores non-video links and plain text", () => {
    const { urls, excess } = extractVideoUrls(
      "See https://example.com/article and https://google.com — thoughts?",
    );
    expect(urls).toEqual([]);
    expect(excess).toEqual([]);
  });

  it("returns an empty result for text with no URLs at all", () => {
    const { urls, excess } = extractVideoUrls("What hooks are trending right now?");
    expect(urls).toEqual([]);
    expect(excess).toEqual([]);
  });

  it("strips trailing sentence punctuation from a pasted URL", () => {
    const { urls } = extractVideoUrls(
      "Thoughts on https://youtu.be/dQw4w9WgXcQ?",
    );
    expect(urls).toEqual(["https://youtu.be/dQw4w9WgXcQ"]);
  });

  it("dedupes the same link pasted twice", () => {
    const url = "https://www.tiktok.com/@user/video/111";
    const { urls } = extractVideoUrls(`${url} and again ${url}`);
    expect(urls).toEqual([url]);
  });

  it("caps at MAX_ASK_VIDEO_LINKS and reports the rest as excess", () => {
    const urls = Array.from(
      { length: MAX_ASK_VIDEO_LINKS + 2 },
      (_, i) => `https://www.tiktok.com/@user/video/${1000 + i}`,
    );
    const { urls: kept, excess } = extractVideoUrls(urls.join(" "));
    expect(kept).toHaveLength(MAX_ASK_VIDEO_LINKS);
    expect(kept).toEqual(urls.slice(0, MAX_ASK_VIDEO_LINKS));
    expect(excess).toEqual(urls.slice(MAX_ASK_VIDEO_LINKS));
  });
});

// ─── resolveUserVideoLinks ──────────────────────────────────────────────────

const URL = "https://www.tiktok.com/@user/video/111";

describe("resolveUserVideoLinks — PublicCreatorVideo path", () => {
  it("corpus-hit shortcut: an existing transcript is reused, no transcription call", async () => {
    resolvePublicCreatorVideoFromUrlMock.mockResolvedValue({
      type: ReferenceVideoType.PUBLIC_CREATOR_VIDEO,
      referenceVideoId: "pcv1",
      created: false,
    });
    prismaMock.publicCreatorVideo.findUniqueOrThrow.mockResolvedValue({
      transcript: "already have this one",
      caption: "cap",
      postUrl: "https://www.tiktok.com/@user/video/111",
      viewCount: 10,
      likeCount: 2,
      creator: { username: "user", platform: "TIKTOK" },
    });

    const { items, failures } = await resolveUserVideoLinks([URL]);

    expect(failures).toEqual([]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      url: URL,
      transcript: "already have this one",
      cached: true,
      platform: "TIKTOK",
      creatorHandle: "user",
    });
    expect(transcribeFromMediaMock).not.toHaveBeenCalled();
    expect(reserveDailyAsrBudgetMock).not.toHaveBeenCalled();
  });

  it("budget-cap path: the shared daily ASR budget is exhausted", async () => {
    resolvePublicCreatorVideoFromUrlMock.mockResolvedValue({
      type: ReferenceVideoType.PUBLIC_CREATOR_VIDEO,
      referenceVideoId: "pcv2",
      created: true,
    });
    prismaMock.publicCreatorVideo.findUniqueOrThrow.mockResolvedValue({
      transcript: null,
      caption: null,
      postUrl: URL,
      viewCount: 0,
      likeCount: 0,
      creator: { username: "user", platform: "TIKTOK" },
    });
    reserveDailyAsrBudgetMock.mockResolvedValue(deniedReservation());

    const { items, failures } = await resolveUserVideoLinks([URL]);

    expect(items).toEqual([]);
    expect(failures).toEqual([{ url: URL, reason: ASR_BUDGET_EXHAUSTED_MESSAGE }]);
    expect(transcribeFromMediaMock).not.toHaveBeenCalled();
  });

  it("transcribes a novel link and persists via transcribeFromMedia (the url→transcript cache)", async () => {
    resolvePublicCreatorVideoFromUrlMock.mockResolvedValue({
      type: ReferenceVideoType.PUBLIC_CREATOR_VIDEO,
      referenceVideoId: "pcv3",
      created: true,
    });
    prismaMock.publicCreatorVideo.findUniqueOrThrow.mockResolvedValue({
      transcript: null,
      caption: "a caption",
      postUrl: URL,
      viewCount: 5,
      likeCount: 1,
      creator: { username: "user", platform: "TIKTOK" },
    });
    transcribeFromMediaMock.mockResolvedValue("fresh transcript");

    const { items, failures } = await resolveUserVideoLinks([URL]);

    expect(failures).toEqual([]);
    expect(items[0]).toMatchObject({
      transcript: "fresh transcript",
      cached: false,
    });
    expect(transcribeFromMediaMock).toHaveBeenCalledWith("pcv3");
  });

  it("a transcription failure is reported as a per-link failure and refunds the budget reservation", async () => {
    resolvePublicCreatorVideoFromUrlMock.mockResolvedValue({
      type: ReferenceVideoType.PUBLIC_CREATOR_VIDEO,
      referenceVideoId: "pcv4",
      created: true,
    });
    prismaMock.publicCreatorVideo.findUniqueOrThrow.mockResolvedValue({
      transcript: null,
      caption: null,
      postUrl: URL,
      viewCount: 0,
      likeCount: 0,
      creator: { username: "user", platform: "TIKTOK" },
    });
    const reservation = allowedReservation();
    reserveDailyAsrBudgetMock.mockResolvedValue(reservation);
    transcribeFromMediaMock.mockRejectedValue(
      new Error("Could not download the video for transcription."),
    );

    const { items, failures } = await resolveUserVideoLinks([URL]);

    expect(items).toEqual([]);
    expect(failures).toHaveLength(1);
    expect(failures[0].url).toBe(URL);
    expect(failures[0].reason).toContain("could not transcribe this video");
    expect(reservation.release).toHaveBeenCalledTimes(1);
  });

  // Regression: the outer hold here is an ADMISSION CHECK only —
  // transcribeFromMedia books its own minutes immediately before the Groq
  // call, and that inner booking is the authoritative meter. If the outer
  // hold survives a SUCCESSFUL transcription, one pasted link charges the
  // shared daily cap twice and exhausts it at half the real spend.
  it("a SUCCESSFUL transcription charges the day once: the admission hold is released, never reconciled", async () => {
    resolvePublicCreatorVideoFromUrlMock.mockResolvedValue({
      type: ReferenceVideoType.PUBLIC_CREATOR_VIDEO,
      referenceVideoId: "pcv3b",
      created: true,
    });
    prismaMock.publicCreatorVideo.findUniqueOrThrow.mockResolvedValue({
      transcript: null,
      caption: null,
      postUrl: URL,
      viewCount: 0,
      likeCount: 0,
      creator: { username: "user", platform: "TIKTOK" },
    });
    const reservation = allowedReservation();
    reserveDailyAsrBudgetMock.mockResolvedValue(reservation);
    transcribeFromMediaMock.mockResolvedValue("fresh transcript");

    const { items, failures } = await resolveUserVideoLinks([URL]);

    expect(failures).toEqual([]);
    expect(items[0]).toMatchObject({ transcript: "fresh transcript" });
    // Exactly one admission hold taken...
    expect(reserveDailyAsrBudgetMock).toHaveBeenCalledTimes(1);
    // ...and given back once transcription took over, so the ONLY minutes
    // that stay booked for this link are transcribeFromMedia's own.
    expect(reservation.release).toHaveBeenCalledTimes(1);
    // Reconciling here would keep a second booking alive — the double charge.
    expect(reservation.reconcile).not.toHaveBeenCalled();
  });

  // Fail-open: Redis down → reserveDailyAsrBudget hands back a noop handle
  // whose release() is a documented no-op. The unconditional release must stay
  // harmless there (no throw, link still resolves).
  it("fail-open (noop reservation): releasing the admission hold is harmless", async () => {
    resolvePublicCreatorVideoFromUrlMock.mockResolvedValue({
      type: ReferenceVideoType.PUBLIC_CREATOR_VIDEO,
      referenceVideoId: "pcv3c",
      created: true,
    });
    prismaMock.publicCreatorVideo.findUniqueOrThrow.mockResolvedValue({
      transcript: null,
      caption: null,
      postUrl: URL,
      viewCount: 0,
      likeCount: 0,
      creator: { username: "user", platform: "TIKTOK" },
    });
    // Exactly what asr-budget.ts's `noop` looks like when Redis is unreachable.
    const noop = {
      allowed: true,
      release: vi.fn(async () => {}),
      reconcile: vi.fn(async () => {}),
    };
    reserveDailyAsrBudgetMock.mockResolvedValue(noop);
    transcribeFromMediaMock.mockResolvedValue("fresh transcript");

    const { items, failures } = await resolveUserVideoLinks([URL]);

    expect(failures).toEqual([]);
    expect(items[0]).toMatchObject({ transcript: "fresh transcript" });
    expect(noop.release).toHaveBeenCalledTimes(1);
  });

  it("no ASR key configured — fails the link without touching the budget", async () => {
    resolvePublicCreatorVideoFromUrlMock.mockResolvedValue({
      type: ReferenceVideoType.PUBLIC_CREATOR_VIDEO,
      referenceVideoId: "pcv5",
      created: true,
    });
    prismaMock.publicCreatorVideo.findUniqueOrThrow.mockResolvedValue({
      transcript: null,
      caption: null,
      postUrl: URL,
      viewCount: 0,
      likeCount: 0,
      creator: { username: "user", platform: "TIKTOK" },
    });
    hasAsrKeyMock.mockReturnValue(false);

    const { failures } = await resolveUserVideoLinks([URL]);

    expect(failures).toEqual([
      { url: URL, reason: "transcription is not configured on this server" },
    ]);
    expect(reserveDailyAsrBudgetMock).not.toHaveBeenCalled();
  });
});

describe("resolveUserVideoLinks — per-link failure isolation", () => {
  it("private/region-locked/fetch-fail on one link never sinks the rest", async () => {
    const goodUrl = "https://www.tiktok.com/@user/video/222";
    const badUrl = "https://www.tiktok.com/@user/video/333";

    resolvePublicCreatorVideoFromUrlMock.mockImplementation(async (url: string) => {
      if (url === badUrl) {
        throw new ReferenceScrapeError("This video is private or unavailable.");
      }
      return {
        type: ReferenceVideoType.PUBLIC_CREATOR_VIDEO,
        referenceVideoId: "pcv-good",
        created: false,
      };
    });
    prismaMock.publicCreatorVideo.findUniqueOrThrow.mockResolvedValue({
      transcript: "cached transcript",
      caption: null,
      postUrl: goodUrl,
      viewCount: 1,
      likeCount: 1,
      creator: { username: "user", platform: "TIKTOK" },
    });

    const { items, failures } = await resolveUserVideoLinks([goodUrl, badUrl]);

    expect(items).toHaveLength(1);
    expect(items[0].url).toBe(goodUrl);
    expect(failures).toEqual([
      { url: badUrl, reason: "This video is private or unavailable." },
    ]);
  });

  it("an unrecognized/unparseable URL surfaces InvalidReferenceUrlError's message", async () => {
    resolvePublicCreatorVideoFromUrlMock.mockRejectedValue(
      new InvalidReferenceUrlError("Unrecognized video URL."),
    );

    const { items, failures } = await resolveUserVideoLinks(["https://bad.example/x"]);

    expect(items).toEqual([]);
    expect(failures).toEqual([
      { url: "https://bad.example/x", reason: "Unrecognized video URL." },
    ]);
  });

  it("preserves input order across concurrent resolution regardless of completion timing", async () => {
    const urls = ["https://t/1", "https://t/2", "https://t/3"];
    resolvePublicCreatorVideoFromUrlMock.mockImplementation(
      async (url: string) => {
        // Reverse-order resolution latency — url 3 resolves fastest.
        const delay = url.endsWith("1") ? 15 : url.endsWith("2") ? 8 : 1;
        await new Promise((r) => setTimeout(r, delay));
        return {
          type: ReferenceVideoType.PUBLIC_CREATOR_VIDEO,
          referenceVideoId: url,
          created: false,
        };
      },
    );
    prismaMock.publicCreatorVideo.findUniqueOrThrow.mockImplementation(
      async ({ where: { id } }: { where: { id: string } }) => ({
        transcript: `t-${id}`,
        caption: null,
        postUrl: id,
        viewCount: 0,
        likeCount: 0,
        creator: { username: "user", platform: "TIKTOK" },
      }),
    );

    const { items } = await resolveUserVideoLinks(urls);
    expect(items.map((i) => i.url)).toEqual(urls);
  });
});

describe("resolveUserVideoLinks — TrendVideo path", () => {
  it("corpus-hit shortcut: an existing TrendVideo transcript is reused", async () => {
    resolvePublicCreatorVideoFromUrlMock.mockResolvedValue({
      type: ReferenceVideoType.TREND_VIDEO,
      referenceVideoId: "tv1",
      created: false,
    });
    prismaMock.trendVideo.findUniqueOrThrow.mockResolvedValue({
      transcript: "corpus transcript",
      caption: "cap",
      postUrl: URL,
      viewCount: 100,
      likeCount: 10,
      mediaUrl: "https://cdn/video.mp4",
      creatorHandle: "trendcreator",
      platform: "TIKTOK",
    });

    const { items, failures } = await resolveUserVideoLinks([URL]);

    expect(failures).toEqual([]);
    expect(items[0]).toMatchObject({
      transcript: "corpus transcript",
      cached: true,
      creatorHandle: "trendcreator",
    });
    expect(transcribeFromUrlWithOutcomeMock).not.toHaveBeenCalled();
  });

  it("transcribes a not-yet-enriched TrendVideo hit and persists the transcript", async () => {
    resolvePublicCreatorVideoFromUrlMock.mockResolvedValue({
      type: ReferenceVideoType.TREND_VIDEO,
      referenceVideoId: "tv2",
      created: false,
    });
    prismaMock.trendVideo.findUniqueOrThrow.mockResolvedValue({
      transcript: null,
      caption: null,
      postUrl: URL,
      viewCount: 0,
      likeCount: 0,
      mediaUrl: "https://cdn/video.mp4",
      creatorHandle: "trendcreator",
      platform: "TIKTOK",
    });
    prismaMock.trendVideo.update.mockResolvedValue({});
    transcribeFromUrlWithOutcomeMock.mockResolvedValue({
      status: "ok",
      transcript: "newly transcribed",
      durationSec: 12,
    });

    const { items, failures } = await resolveUserVideoLinks([URL]);

    expect(failures).toEqual([]);
    expect(items[0]).toMatchObject({ transcript: "newly transcribed", cached: false });
    expect(prismaMock.trendVideo.update).toHaveBeenCalledWith({
      where: { id: "tv2" },
      data: { transcript: "newly transcribed" },
    });
  });

  it("a stale/unfetchable TrendVideo media URL fails the link, not the whole ask", async () => {
    resolvePublicCreatorVideoFromUrlMock.mockResolvedValue({
      type: ReferenceVideoType.TREND_VIDEO,
      referenceVideoId: "tv3",
      created: false,
    });
    prismaMock.trendVideo.findUniqueOrThrow.mockResolvedValue({
      transcript: null,
      caption: null,
      postUrl: URL,
      viewCount: 0,
      likeCount: 0,
      mediaUrl: null,
      creatorHandle: "trendcreator",
      platform: "TIKTOK",
    });
    transcribeFromUrlWithOutcomeMock.mockResolvedValue({
      status: "skipped",
      reason: "no-media-url",
    });

    const { items, failures } = await resolveUserVideoLinks([URL]);

    expect(items).toEqual([]);
    expect(failures).toHaveLength(1);
    expect(failures[0].reason).toContain("could not transcribe this video");
  });
});

// ─── formatUserVideoBlock ───────────────────────────────────────────────────

describe("formatUserVideoBlock", () => {
  const base: UserVideoItem = {
    url: URL,
    id: "pcv1",
    source: "PUBLIC_CREATOR_VIDEO",
    platform: "TIKTOK",
    postUrl: URL,
    thumbUrl: null,
    creatorHandle: "creator",
    caption: "a caption",
    transcript: "the transcript text",
    viewCount: 1234,
    likeCount: 56,
    cached: false,
  };

  it("renders a numbered block citable by URL, not [n]", () => {
    const block = formatUserVideoBlock(base, 1);
    expect(block).toContain("[Provided video 1]");
    expect(block).toContain(URL);
    expect(block).toContain("@creator");
    expect(block).toContain("the transcript text");
    expect(block).toContain("1,234 views");
  });

  it("falls back to 'unknown creator' when creatorHandle is null", () => {
    const block = formatUserVideoBlock({ ...base, creatorHandle: null }, 1);
    expect(block).toContain("unknown creator");
  });

  it("truncates a very long transcript", () => {
    const block = formatUserVideoBlock(
      { ...base, transcript: "x".repeat(10_000) },
      1,
    );
    expect(block).toContain("[transcript truncated]");
    expect(block.length).toBeLessThan(10_000);
  });
});

// ─── buildLinkNote ──────────────────────────────────────────────────────────

describe("buildLinkNote", () => {
  it("returns null when there is nothing to report", () => {
    expect(buildLinkNote([], 0)).toBeNull();
  });

  it("lists per-link failures with their reasons (singular)", () => {
    const note = buildLinkNote([{ url: "https://t/1", reason: "private video" }], 0);
    expect(note).toContain("1 provided link could not be processed");
    expect(note).toContain("https://t/1: private video");
  });

  it("pluralizes failures and reports the excess-link cap note", () => {
    const note = buildLinkNote(
      [
        { url: "https://t/1", reason: "private video" },
        { url: "https://t/2", reason: ASR_BUDGET_EXHAUSTED_MESSAGE },
      ],
      3,
    );
    expect(note).toContain("2 provided links could not be processed");
    expect(note).toContain(`3 additional links were not processed (limit is ${MAX_ASK_VIDEO_LINKS} video links per question)`);
  });

  it("singularizes the excess note for exactly one extra link", () => {
    const note = buildLinkNote([], 1);
    expect(note).toBe(
      `1 additional link was not processed (limit is ${MAX_ASK_VIDEO_LINKS} video links per question).`,
    );
  });
});

// ─── userVideoCitations ─────────────────────────────────────────────────────
//
// The Sources strip on the LINK-ONLY path. Before this existed, skipping
// retrieval meant `citations: []`, and `SourcesRail` renders nothing at all
// for an empty array — so the ask whose source the creator is SUREST of (the
// video they just pasted) was the one ask that showed no source.
describe("userVideoCitations", () => {
  const item: UserVideoItem = {
    url: "https://www.instagram.com/p/DcUI7_MSZJ0/",
    id: "pcv_1",
    source: "PUBLIC_CREATOR_VIDEO",
    platform: "INSTAGRAM",
    postUrl: "https://www.instagram.com/p/DcUI7_MSZJ0/",
    thumbUrl: "https://cdn/thumb.jpg",
    creatorHandle: "alice",
    caption: "a caption",
    transcript: "hello there",
    viewCount: 10,
    likeCount: 2,
    cached: true,
  };

  it("cites the pasted videos, in order, 1-based", () => {
    const second = { ...item, id: "tv_2", source: "TREND_VIDEO" as const };
    const cites = userVideoCitations([item, second]);

    expect(cites.map((c) => c.index)).toEqual([1, 2]);
    expect(cites.map((c) => c.trendVideoId)).toEqual(["pcv_1", "tv_2"]);
    // `source` decides which table /api/thumbnail resolves the id against, so
    // a wrong value is a silently broken thumbnail, not a type error.
    expect(cites.map((c) => c.source)).toEqual([
      "PUBLIC_CREATOR_VIDEO",
      "TREND_VIDEO",
    ]);
    expect(cites.every((c) => c.kind === "video")).toBe(true);
  });

  it("leaves hook and format null rather than inventing them", () => {
    // A pasted link is not an enriched corpus row. There is no derived hook or
    // format for it, and printing a guessed one on the card would be a claim
    // the pipeline never made.
    const [cite] = userVideoCitations([item]);
    expect(cite.hook).toBeNull();
    expect(cite.format).toBeNull();
  });

  it("is empty when nothing resolved, so a failed link cites nothing", () => {
    // Failures never reach here — they are reported by buildLinkNote. The
    // strip must not cite a video the answer could not read.
    expect(userVideoCitations([])).toEqual([]);
  });
});
