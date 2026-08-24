/**
 * The Instagram id-space bridge, and the user-facing copy at the 422 boundary.
 *
 * DEFECT: an Instagram paste could never match the Instagram library
 * ─────────────────────────────────────────────────────────────────
 * `resolvePublicCreatorVideoFromUrl` looked the pasted video up by
 * `platformVideoId`, passing `parseVideoUrl`'s capture — which for Instagram
 * is the **shortcode** (`DVg3qhmDzH4`). The library stores Instagram rows
 * under the numeric **media pk** (`igMediaIdOf`, e.g. `3900557621921709539`).
 * Two id spaces that never meet. Production counts, 2026-07-29:
 *
 *     PublicCreatorVideo INSTAGRAM: numeric-pk 11,754 / non-numeric 55
 *     TrendVideo         INSTAGRAM: numeric-pk  2,562 / non-numeric 55
 *     PublicCreatorVideo TIKTOK:    numeric     3,255 / non-numeric  0
 *
 * ~99.5% of the Instagram library was unreachable from a paste, so every IG
 * paste bought a metered, fallback-less RapidAPI scrape — including for videos
 * already mirrored and transcribed. (TikTok was never affected: its URL id and
 * its stored id are the same number.)
 *
 * THE FIX AND ITS HAZARD
 * ──────────────────────
 * The shortcode is present in `postUrl` on 100% of those rows, and both tables
 * carry `@@index([postUrl])`. But matching a shortcode inside a URL invites a
 * FALSE MATCH: shortcodes are not self-delimiting, so `/reel/ABC` is a literal
 * substring of `/reel/ABCDEF` — a `contains` probe would silently attach a
 * DIFFERENT creator's video to the user's post. That is far worse than the
 * billed scrape it saves. Hence exact `postUrl IN (<closed candidate set>)`
 * plus re-normalization of the matched row's own postUrl.
 *
 * MUTATION PROOF (run before committing): switching the probe to
 * `{ postUrl: { contains: platformVideoId } }` makes "does NOT false-match a
 * shortcode PREFIX" red; deleting the `mediaKeyFromUrl` re-verification makes
 * "rejects a row the query returned but whose own URL disagrees" red; removing
 * the rung entirely makes "resolves WITHOUT any scrape" red.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    publicCreatorVideo: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      upsert: vi.fn(),
    },
    trendVideo: { findUnique: vi.fn(), findMany: vi.fn() },
    publicCreator: { upsert: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

vi.mock("@/lib/queue", () => ({
  popularCreatorEnrichQueue: { add: vi.fn(async () => ({ id: "job" })) },
}));

const { recordAlertMock } = vi.hoisted(() => ({ recordAlertMock: vi.fn() }));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: recordAlertMock,
  }),
);

// parseVideoUrl, mediaKeyFromUrl and InstagramMetadataUnavailableError all keep
// their real implementations — the id extraction and the anti-false-match
// guards ARE what is under test here. Only the network call is stubbed.
const { fetchSingleVideoMock } = vi.hoisted(() => ({
  fetchSingleVideoMock: vi.fn(),
}));
vi.mock("@/lib/scrape/fetch-single-video", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/scrape/fetch-single-video")>(
      "@/lib/scrape/fetch-single-video",
    );
  return { ...actual, fetchSingleVideo: fetchSingleVideoMock };
});

const { mirrorThumbnailsMock } = vi.hoisted(() => ({
  mirrorThumbnailsMock: vi.fn(),
}));
vi.mock("@/lib/inspiration/thumbnail-mirror", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/inspiration/thumbnail-mirror")>(
      "@/lib/inspiration/thumbnail-mirror",
    );
  return { ...actual, mirrorThumbnails: mirrorThumbnailsMock };
});

import {
  resolvePublicCreatorVideoFromUrl,
  ReferenceScrapeError,
} from "@/lib/posts/reference-from-url";
import { InstagramMetadataUnavailableError } from "@/lib/scrape/fetch-single-video";
import { Looter2BudgetExhaustedError } from "@/lib/scrape/looter2-budget";

/** A real reel already in the library, stored under its NUMERIC pk. */
const SHORTCODE = "DVg3qhmDzH4";
const IG_URL = `https://www.instagram.com/reel/${SHORTCODE}/`;
const STORED_POST_URL = `https://www.instagram.com/reel/${SHORTCODE}/`;

/**
 * Faithful stand-in for Postgres' `postUrl IN (...)`: it honours the candidate
 * list exactly. Using a real matcher (rather than an unconditional
 * mockResolvedValue) is what makes the prefix test meaningful — a `contains`
 * implementation would hand this helper a different filter and still miss,
 * so the test also asserts the filter SHAPE separately.
 */
function corpusFindMany(rows: Array<{ id: string; postUrl: string }>) {
  return async (args: { where: { postUrl?: { in?: string[] } } }) => {
    const list = args.where.postUrl?.in;
    if (!Array.isArray(list)) return [];
    return rows.filter((r) => list.includes(r.postUrl));
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  // Rung 1 always misses for Instagram — that IS the defect being bridged.
  prismaMock.publicCreatorVideo.findFirst.mockResolvedValue(null);
  prismaMock.trendVideo.findUnique.mockResolvedValue(null);
  prismaMock.publicCreatorVideo.findMany.mockImplementation(corpusFindMany([]));
  prismaMock.trendVideo.findMany.mockImplementation(corpusFindMany([]));
  prismaMock.publicCreator.upsert.mockResolvedValue({ id: "creator-1" });
  prismaMock.publicCreatorVideo.upsert.mockResolvedValue({
    id: "pcv-new",
    enrichedAt: null,
    unEnrichable: false,
    postUrl: IG_URL,
    mediaUrl: null,
    mirroredVideoKey: null,
    videoMirrorAttemptedAt: null,
    videoMirrorWarmAttemptedAt: null,
  });
  mirrorThumbnailsMock.mockResolvedValue([{ url: null, durable: false }]);
  recordAlertMock.mockResolvedValue(undefined);
  fetchSingleVideoMock.mockRejectedValue(
    new Error("fetchSingleVideo must not be called in a library-hit test"),
  );
});

describe("Instagram paste — resolves against a row we already hold (no scrape)", () => {
  it("reuses an existing PublicCreatorVideo WITHOUT any RapidAPI call, even though its platformVideoId is a numeric pk", async () => {
    // Exactly the production shape: the row's platformVideoId column holds the
    // numeric pk, so rung 1 (findFirst on platformVideoId) misses…
    prismaMock.publicCreatorVideo.findFirst.mockResolvedValue(null);
    // …and only the postUrl identity rung can find it.
    prismaMock.publicCreatorVideo.findMany.mockImplementation(
      corpusFindMany([{ id: "pcv-existing", postUrl: STORED_POST_URL }]),
    );

    const res = await resolvePublicCreatorVideoFromUrl(IG_URL);

    expect(res).toEqual({
      type: "PUBLIC_CREATOR_VIDEO",
      referenceVideoId: "pcv-existing",
      created: false,
    });
    // THE POINT: zero metered provider calls, and no new rows.
    expect(fetchSingleVideoMock).not.toHaveBeenCalled();
    expect(prismaMock.publicCreator.upsert).not.toHaveBeenCalled();
    expect(prismaMock.publicCreatorVideo.upsert).not.toHaveBeenCalled();
  });

  it("falls back to a TrendVideo held under the same URL identity", async () => {
    prismaMock.trendVideo.findMany.mockImplementation(
      corpusFindMany([{ id: "trend-existing", postUrl: STORED_POST_URL }]),
    );

    const res = await resolvePublicCreatorVideoFromUrl(IG_URL);

    expect(res).toEqual({
      type: "TREND_VIDEO",
      referenceVideoId: "trend-existing",
      created: false,
    });
    expect(fetchSingleVideoMock).not.toHaveBeenCalled();
  });

  it("matches a row stored under a DIFFERENT path kind (/p/) or without a trailing slash", async () => {
    prismaMock.publicCreatorVideo.findMany.mockImplementation(
      corpusFindMany([
        { id: "pcv-p-kind", postUrl: `https://www.instagram.com/p/${SHORTCODE}` },
      ]),
    );

    const res = await resolvePublicCreatorVideoFromUrl(IG_URL);

    expect(res.referenceVideoId).toBe("pcv-p-kind");
    expect(fetchSingleVideoMock).not.toHaveBeenCalled();
  });

  it("probes with an EXACT, bounded `in` list of full URLs — never an unanchored substring", async () => {
    await resolvePublicCreatorVideoFromUrl(IG_URL).catch(() => {});

    expect(prismaMock.publicCreatorVideo.findMany).toHaveBeenCalledTimes(1);
    const args = prismaMock.publicCreatorVideo.findMany.mock.calls[0][0] as {
      where: { postUrl: Record<string, unknown> };
      take?: number;
    };
    // `in` — not `contains` / `startsWith` / `search`, all of which are either
    // a full table scan, a false-match hazard, or both.
    expect(Object.keys(args.where.postUrl)).toEqual(["in"]);
    const candidates = args.where.postUrl.in as string[];
    // Bounded: 4 IG path kinds × trailing-slash variants.
    expect(candidates.length).toBeLessThanOrEqual(8);
    // Every candidate is a complete canonical URL, not a bare shortcode.
    for (const c of candidates) {
      expect(c).toMatch(/^https:\/\/www\.instagram\.com\/(reel|reels|p|tv)\//);
      expect(c).toContain(SHORTCODE);
    }
    expect(args.take).toBe(5);
  });
});

describe("Instagram paste — a near-miss shortcode must NOT false-match", () => {
  const SHORT = "ABC";
  const SHORT_URL = `https://www.instagram.com/reel/${SHORT}/`;
  const LONGER_STORED = "https://www.instagram.com/reel/ABCDEF/";

  it("does NOT false-match a shortcode PREFIX of a longer stored shortcode", async () => {
    // The library holds /reel/ABCDEF/. The user pastes /reel/ABC/.
    // A `contains: "ABC"` probe would return the ABCDEF row and attach the
    // WRONG VIDEO to the user's post.
    prismaMock.publicCreatorVideo.findMany.mockImplementation(
      corpusFindMany([{ id: "pcv-WRONG-VIDEO", postUrl: LONGER_STORED }]),
    );
    prismaMock.trendVideo.findMany.mockImplementation(
      corpusFindMany([{ id: "trend-WRONG-VIDEO", postUrl: LONGER_STORED }]),
    );
    fetchSingleVideoMock.mockResolvedValue({
      platform: "INSTAGRAM",
      platformVideoId: SHORT,
      caption: "the real ABC video",
      thumbnailUrl: null,
      viewCount: 0,
      likeCount: 0,
      commentCount: 0,
      postedAt: null,
      author: null,
    });

    const res = await resolvePublicCreatorVideoFromUrl(SHORT_URL);

    expect(res.referenceVideoId).not.toBe("pcv-WRONG-VIDEO");
    expect(res.referenceVideoId).not.toBe("trend-WRONG-VIDEO");
    // Correct behaviour is a MISS: pay for the scrape rather than attach
    // someone else's video.
    expect(res.created).toBe(true);
    expect(fetchSingleVideoMock).toHaveBeenCalledTimes(1);

    // Belt and braces: the candidate list itself can never contain the longer
    // stored URL, so the query cannot return it in the first place.
    const args = prismaMock.publicCreatorVideo.findMany.mock.calls[0][0] as {
      where: { postUrl: { in: string[] } };
    };
    expect(args.where.postUrl.in).not.toContain(LONGER_STORED);
  });

  it("rejects a row the query returned but whose OWN url disagrees — re-verification, not the query, is the authority", async () => {
    // Simulate a looser/less careful query (or a future refactor) handing back
    // a row that does not actually belong to this media. The
    // `mediaKeyFromUrl` re-check must throw it out anyway.
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      { id: "pcv-WRONG-VIDEO", postUrl: LONGER_STORED },
    ]);
    fetchSingleVideoMock.mockResolvedValue({
      platform: "INSTAGRAM",
      platformVideoId: SHORT,
      caption: null,
      thumbnailUrl: null,
      viewCount: 0,
      likeCount: 0,
      commentCount: 0,
      postedAt: null,
      author: null,
    });

    const res = await resolvePublicCreatorVideoFromUrl(SHORT_URL);

    expect(res.referenceVideoId).not.toBe("pcv-WRONG-VIDEO");
    expect(res.created).toBe(true);
  });

  it("is case-sensitive — Instagram shortcodes differing only in case are different videos", async () => {
    prismaMock.publicCreatorVideo.findMany.mockImplementation(
      corpusFindMany([
        {
          id: "pcv-lowercase",
          postUrl: `https://www.instagram.com/reel/${SHORTCODE.toLowerCase()}/`,
        },
      ]),
    );
    fetchSingleVideoMock.mockResolvedValue({
      platform: "INSTAGRAM",
      platformVideoId: SHORTCODE,
      caption: null,
      thumbnailUrl: null,
      viewCount: 0,
      likeCount: 0,
      commentCount: 0,
      postedAt: null,
      author: null,
    });

    const res = await resolvePublicCreatorVideoFromUrl(IG_URL);

    expect(res.referenceVideoId).not.toBe("pcv-lowercase");
    expect(res.created).toBe(true);
  });
});

describe("Reference attach — what the user is told, and what gets recorded", () => {
  it("a provider 402 reaches the user as the honest per-mode copy, never the provider's billing string", async () => {
    const providerError = new InstagramMetadataUnavailableError(
      "provider-payment-required",
      "Looter2 /post payment required (HTTP 402) — the RapidAPI plan is exhausted or unpaid",
      { status: 402 },
    );
    fetchSingleVideoMock.mockRejectedValue(providerError);

    const thrown = await resolvePublicCreatorVideoFromUrl(IG_URL).catch(
      (e) => e,
    );

    expect(thrown).toBeInstanceOf(ReferenceScrapeError);
    // The 422 body is this message verbatim — so it must be the safe copy.
    expect(thrown.message).toBe(providerError.userMessage);
    expect(thrown.message).not.toMatch(/rapidapi|402|unpaid|plan/i);
    expect(thrown.message).not.toMatch(/no usable data/i);
  });

  it("records ONE alert keyed on (platform, mode) — not per URL, so an outage is one row not one-per-paste", async () => {
    fetchSingleVideoMock.mockRejectedValue(
      new InstagramMetadataUnavailableError(
        "provider-payment-required",
        "Looter2 /post payment required (HTTP 402)",
        { status: 402 },
      ),
    );

    await resolvePublicCreatorVideoFromUrl(IG_URL).catch(() => {});
    await resolvePublicCreatorVideoFromUrl(
      "https://www.instagram.com/reel/SomeOtherCode/",
    ).catch(() => {});

    expect(recordAlertMock).toHaveBeenCalledTimes(2);
    const [first, second] = recordAlertMock.mock.calls.map((c) => c[0]);
    // Identical fingerprint inputs → recordAlert's dedup collapses them into a
    // single SystemAlert row with a rising occurrenceCount.
    expect(first.entityType).toBe("reference-attach");
    expect(first.entityId).toBe("INSTAGRAM:provider-payment-required");
    expect(second.entityId).toBe(first.entityId);
    // …and it files as the billing code, which this path could never emit
    // before /post started typing its 402s.
    expect(first.code).toBe("SCRAPE_PROVIDER_PAYMENT_REQUIRED");
    expect(first.severity).toBe("ERROR");
    // The URL is kept for triage but deliberately out of the fingerprint.
    expect(first.context.url).toBe(IG_URL);
  });

  it("a deleted post does not page anyone — WARN, and never the billing code", async () => {
    fetchSingleVideoMock.mockRejectedValue(
      new InstagramMetadataUnavailableError("post-gone", "status:false"),
    );

    await resolvePublicCreatorVideoFromUrl(IG_URL).catch(() => {});

    const alert = recordAlertMock.mock.calls[0][0];
    expect(alert.severity).toBe("WARN");
    expect(alert.code).not.toBe("SCRAPE_PROVIDER_PAYMENT_REQUIRED");
    expect(alert.entityId).toBe("INSTAGRAM:post-gone");
  });

  it("our own daily-budget denial does not tell the creator about our spend gate", async () => {
    fetchSingleVideoMock.mockRejectedValue(
      new Looter2BudgetExhaustedError("interactive", 7500, 7500),
    );

    const thrown = await resolvePublicCreatorVideoFromUrl(IG_URL).catch(
      (e) => e,
    );

    expect(thrown).toBeInstanceOf(ReferenceScrapeError);
    expect(thrown.message).toMatch(/your link is fine/i);
    expect(thrown.message).not.toMatch(/budget|quota|limit for looking up.*\d/i);
  });

  it("a non-Instagram scrape error still passes its message through unchanged", async () => {
    fetchSingleVideoMock.mockRejectedValue(new Error("yt-dlp error: boom"));

    const thrown = await resolvePublicCreatorVideoFromUrl(
      "https://www.tiktok.com/@chef/video/7300000000000000001",
    ).catch((e) => e);

    expect(thrown).toBeInstanceOf(ReferenceScrapeError);
    expect(thrown.message).toBe("yt-dlp error: boom");
  });
});
