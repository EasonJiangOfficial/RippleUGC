/**
 * Tests for the S3-mirror fast path added to lib/inspiration/media-proxy.ts.
 *
 * The point of the mirror is COST: once a video's bytes are in our bucket, a
 * play must resolve without a liveness probe and — critically — without the
 * paid RapidAPI single-post re-scrape. Several assertions below therefore
 * assert `scrapeInstagramPost` was NOT called; that is the RapidAPI spend,
 * expressed as a test.
 *
 * Also pins the two safety properties:
 *   - a presign failure DEGRADES to the pre-mirror resolution order rather than
 *     failing playback;
 *   - the mirror lookup (step 0) now runs BEFORE any platform-specific logic,
 *     for every platform — including TikTok, which has no other path to
 *     playable bytes at all (see media-proxy.ts's module doc for why this
 *     changed: the play route now deliberately enqueues a yt-dlp mirror job
 *     for TikTok rows, so a TikTok row CAN legitimately carry a mirror key).
 *
 * All I/O is injected — no S3 client is constructed and no network is touched.
 */
import { describe, it, expect, vi } from "vitest";
import {
  resolvePlayableVideoUrl,
  type PlaybackRow,
} from "@/lib/inspiration/media-proxy";

const MIRROR_KEY = "inspiration/videos/TREND_VIDEO/row-1.mp4";
const SIGNED = "https://bucket.s3.us-east-1.amazonaws.com/signed-object?X-Amz-Signature=x";

function row(overrides: Partial<PlaybackRow> = {}): PlaybackRow {
  return {
    id: "row-1",
    platform: "INSTAGRAM",
    postUrl: "https://www.instagram.com/reel/ABC123/",
    mediaUrl: "https://scontent.cdninstagram.com/v/fresh.mp4",
    platformVideoId: "ig-vid-1",
    ...overrides,
  };
}

describe("resolvePlayableVideoUrl — S3 mirror fast path", () => {
  it("serves a mirrored video from S3 with NO probe and NO RapidAPI re-scrape", async () => {
    const probeAlive = vi.fn();
    const scrapeInstagramPost = vi.fn();
    const presignMirroredVideo = vi.fn().mockResolvedValue(SIGNED);

    const res = await resolvePlayableVideoUrl(row({ mirroredVideoKey: MIRROR_KEY }), {
      probeAlive,
      presignMirroredVideo,
      recoveryDeps: { scrapeInstagramPost },
    });

    expect(res).toEqual({ status: "playable", url: SIGNED, origin: "mirror" });
    expect(presignMirroredVideo).toHaveBeenCalledWith(MIRROR_KEY);
    // The whole cost argument for mirroring, asserted:
    expect(scrapeInstagramPost).not.toHaveBeenCalled();
    expect(probeAlive).not.toHaveBeenCalled();
  });

  it("serves from the mirror even when the stored mediaUrl is null and dead", async () => {
    // The realistic steady state: the signed CDN url expired long ago and was
    // never re-persisted. Pre-mirror this row cost one RapidAPI call per play.
    const scrapeInstagramPost = vi.fn();
    const res = await resolvePlayableVideoUrl(
      row({ mirroredVideoKey: MIRROR_KEY, mediaUrl: null }),
      {
        presignMirroredVideo: async () => SIGNED,
        probeAlive: async () => false,
        recoveryDeps: { scrapeInstagramPost },
      },
    );

    expect(res).toEqual({ status: "playable", url: SIGNED, origin: "mirror" });
    expect(scrapeInstagramPost).not.toHaveBeenCalled();
  });
});

describe("resolvePlayableVideoUrl — mirror never breaks playback", () => {
  it("falls through to the stored-url path when presigning throws", async () => {
    const probeAlive = vi.fn().mockResolvedValue(true);
    const res = await resolvePlayableVideoUrl(row({ mirroredVideoKey: MIRROR_KEY }), {
      presignMirroredVideo: async () => {
        throw new Error("AWS_ACCESS_KEY_ID env var is not configured");
      },
      probeAlive,
    });

    // Exactly the pre-mirror behavior — the mirror is a bonus, not a dependency.
    expect(res).toEqual({
      status: "playable",
      url: "https://scontent.cdninstagram.com/v/fresh.mp4",
      origin: "stored",
    });
    expect(probeAlive).toHaveBeenCalled();
  });

  it("falls through when presigning resolves to an empty string", async () => {
    const res = await resolvePlayableVideoUrl(row({ mirroredVideoKey: MIRROR_KEY }), {
      presignMirroredVideo: async () => "",
      probeAlive: async () => true,
    });

    expect(res).toMatchObject({ status: "playable", origin: "stored" });
  });

  it("still reaches the paid re-scrape when the mirror presign fails AND the stored url is dead", async () => {
    const scrapeInstagramPost = vi
      .fn()
      .mockResolvedValue({ mediaUrl: "https://scontent.cdninstagram.com/v/new.mp4" });

    const res = await resolvePlayableVideoUrl(row({ mirroredVideoKey: MIRROR_KEY }), {
      presignMirroredVideo: async () => {
        throw new Error("S3 down");
      },
      probeAlive: async () => false,
      recoveryDeps: { scrapeInstagramPost },
    });

    expect(res).toMatchObject({ status: "playable", origin: "refreshed" });
  });
});

describe("resolvePlayableVideoUrl — mirror step 0 now runs BEFORE any platform-specific logic", () => {
  it("serves TikTok from the mirror when mirroredVideoKey is set (the CURRENT BLOCKER fix)", async () => {
    // This is the ordering flip: step 0 used to sit AFTER a platform gate
    // that rejected TikTok outright, on the reasoning that nothing could ever
    // enqueue a TikTok mirror. That reasoning no longer holds — the play
    // route now deliberately enqueues a yt-dlp mirror job for TikTok rows —
    // so a TikTok row WITH a mirror key must resolve exactly like an
    // Instagram one: playable, from S3, no probe, no RapidAPI.
    const probeAlive = vi.fn();
    const scrapeInstagramPost = vi.fn();
    const presignMirroredVideo = vi.fn().mockResolvedValue(SIGNED);
    const res = await resolvePlayableVideoUrl(
      row({ platform: "TIKTOK", mirroredVideoKey: MIRROR_KEY, mediaUrl: null }),
      { probeAlive, presignMirroredVideo, recoveryDeps: { scrapeInstagramPost } },
    );

    expect(res).toEqual({ status: "playable", url: SIGNED, origin: "mirror" });
    expect(presignMirroredVideo).toHaveBeenCalledWith(MIRROR_KEY);
    expect(probeAlive).not.toHaveBeenCalled();
    expect(scrapeInstagramPost).not.toHaveBeenCalled();
  });

  it("falls through to `preparing` (not `unsupported`) for TikTok when the mirror presign fails and no key existed to retry", async () => {
    // With no mirroredVideoKey at all, presign is never attempted, and the
    // TikTok branch reports `preparing` rather than `unsupported` — TikTok
    // bytes ARE obtainable via yt-dlp, just not synchronously here.
    const presignMirroredVideo = vi.fn();
    const res = await resolvePlayableVideoUrl(
      row({ platform: "TIKTOK", mirroredVideoKey: null, mediaUrl: null }),
      { presignMirroredVideo },
    );

    expect(res).toEqual({ status: "preparing", reason: "tiktok-mirror-pending" });
    expect(presignMirroredVideo).not.toHaveBeenCalled();
  });
});

describe("resolvePlayableVideoUrl — rows with no mirror behave exactly as before", () => {
  it("never presigns when mirroredVideoKey is absent", async () => {
    const presignMirroredVideo = vi.fn();
    const res = await resolvePlayableVideoUrl(row(), {
      presignMirroredVideo,
      probeAlive: async () => true,
    });

    expect(res).toMatchObject({ status: "playable", origin: "stored" });
    expect(presignMirroredVideo).not.toHaveBeenCalled();
  });

  it("never presigns when mirroredVideoKey is explicitly null", async () => {
    const presignMirroredVideo = vi.fn();
    await resolvePlayableVideoUrl(row({ mirroredVideoKey: null }), {
      presignMirroredVideo,
      probeAlive: async () => true,
    });

    expect(presignMirroredVideo).not.toHaveBeenCalled();
  });
});
