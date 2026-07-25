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
 *   - the platform gate still runs FIRST, so no mirror key can open a TikTok
 *     playback path.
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

describe("resolvePlayableVideoUrl — the platform gate still runs first", () => {
  it("keeps TikTok unsupported even if the row somehow carries a mirror key", async () => {
    // Nothing ever enqueues a TikTok mirror, but ordering the platform gate
    // BEFORE the mirror lookup means nothing could serve one either. This
    // pins that ordering so a future refactor cannot quietly open a TikTok
    // playback path that the rest of the codebase does not support.
    const presignMirroredVideo = vi.fn();
    const res = await resolvePlayableVideoUrl(
      row({ platform: "TIKTOK", mirroredVideoKey: MIRROR_KEY }),
      { presignMirroredVideo },
    );

    expect(res).toEqual({
      status: "unsupported",
      reason: "no-playable-media-for-TIKTOK",
    });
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
