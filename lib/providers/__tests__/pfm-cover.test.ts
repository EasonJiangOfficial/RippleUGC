/**
 * The cover contract, at the seam where the PFM request body is built.
 *
 * These four assertions are the whole feature's safety net:
 *   1. no cover  -> we send NEITHER field, so the platform keeps picking its
 *      own frame exactly as it did before covers existed. This is the one that
 *      protects every already-scheduled post.
 *   2. a frame   -> `thumbnail_timestamp_ms`, and no `thumbnail_url`.
 *   3. an image  -> `thumbnail_url`, and no `thumbnail_timestamp_ms`.
 *   4. never both on one media item.
 *
 * Asserted on the object we hand to axios, not on a mock's arguments, because
 * the bug this guards against is a field appearing (or vanishing) in the JSON.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { buildPfmMediaItem, buildBatchPublishBody } from "../pfm-batch";
import { resolveVideoCover } from "@/lib/posts/cover";

const VIDEO = "https://cdn.example.com/u1/clip.mp4";

describe("buildPfmMediaItem", () => {
  it("sends neither cover field when there is no cover", () => {
    const item = buildPfmMediaItem(VIDEO);
    expect(item).toEqual({ url: VIDEO });
    expect(item).not.toHaveProperty("thumbnail_url");
    expect(item).not.toHaveProperty("thumbnail_timestamp_ms");
  });

  it("sends thumbnail_timestamp_ms and no thumbnail_url for a chosen frame", () => {
    const item = buildPfmMediaItem(VIDEO, { frameMs: 2500 });
    expect(item).toEqual({ url: VIDEO, thumbnail_timestamp_ms: 2500 });
    expect(item).not.toHaveProperty("thumbnail_url");
  });

  it("keeps a frame of 0 rather than treating it as absent", () => {
    expect(buildPfmMediaItem(VIDEO, { frameMs: 0 })).toEqual({
      url: VIDEO,
      thumbnail_timestamp_ms: 0,
    });
  });

  it("sends thumbnail_url and no timestamp for an uploaded cover", () => {
    const item = buildPfmMediaItem(VIDEO, {
      imageUrl: "https://cdn.example.com/covers/u1/v1.jpg",
    });
    expect(item).toEqual({
      url: VIDEO,
      thumbnail_url: "https://cdn.example.com/covers/u1/v1.jpg",
    });
    expect(item).not.toHaveProperty("thumbnail_timestamp_ms");
  });

  it("never puts both cover fields on one media item", () => {
    // The union type makes this unrepresentable in TypeScript; a plain object
    // carrying both is what a careless runtime caller would produce.
    const both = { imageUrl: "https://cdn.example.com/c.jpg", frameMs: 1000 };
    const item = buildPfmMediaItem(VIDEO, both as never);
    const keys = Object.keys(item);
    expect(
      keys.includes("thumbnail_url") && keys.includes("thumbnail_timestamp_ms"),
    ).toBe(false);
  });
});

describe("buildBatchPublishBody covers", () => {
  const targets = [
    { providerAccountId: "spc_1", platform: "INSTAGRAM" as const },
  ];

  it("omits both fields when no cover is passed", () => {
    const body = buildBatchPublishBody(targets, "hi", VIDEO, "ext-1") as {
      media: Record<string, unknown>[];
    };
    expect(body.media).toEqual([{ url: VIDEO }]);
  });

  it("carries a frame cover into the batch media item", () => {
    const body = buildBatchPublishBody(targets, "hi", VIDEO, "ext-1", {
      cover: { frameMs: 750 },
    }) as { media: Record<string, unknown>[] };
    expect(body.media).toEqual([{ url: VIDEO, thumbnail_timestamp_ms: 750 }]);
  });

  it("carries an uploaded cover into the batch media item", () => {
    const body = buildBatchPublishBody(targets, "hi", VIDEO, "ext-1", {
      cover: { imageUrl: "https://cdn.example.com/c.jpg" },
    }) as { media: Record<string, unknown>[] };
    expect(body.media).toEqual([
      { url: VIDEO, thumbnail_url: "https://cdn.example.com/c.jpg" },
    ]);
  });
});

describe("resolveVideoCover", () => {
  // `getPublicUrl` needs a bucket to shape a URL from. Without one it throws,
  // `getPublicUrlSafe` returns null, and an uploaded cover degrades to "no
  // cover" — which is itself the correct fallback, and is asserted below.
  const priorBucket = process.env.S3_BUCKET_NAME;
  beforeAll(() => {
    process.env.S3_BUCKET_NAME = "ripple-test-bucket";
  });
  afterAll(() => {
    if (priorBucket === undefined) delete process.env.S3_BUCKET_NAME;
    else process.env.S3_BUCKET_NAME = priorBucket;
  });

  it("is undefined when the video has no cover, so nothing is sent", () => {
    expect(
      resolveVideoCover({ coverImagePath: null, coverFrameMs: null }),
    ).toBeUndefined();
    expect(resolveVideoCover(null)).toBeUndefined();
  });

  it("prefers the uploaded image when a row somehow carries both", () => {
    const cover = resolveVideoCover({
      coverImagePath: "covers/u1/v1.jpg",
      coverFrameMs: 900,
    });
    expect(cover?.imageUrl).toContain("covers/u1/v1.jpg");
    expect(cover?.frameMs).toBeUndefined();
  });

  it("returns the frame when only a frame is set", () => {
    expect(
      resolveVideoCover({ coverImagePath: null, coverFrameMs: 1200 }),
    ).toEqual({ frameMs: 1200 });
  });

  it("degrades to no cover when the key cannot be made public", () => {
    const prior = process.env.S3_BUCKET_NAME;
    delete process.env.S3_BUCKET_NAME;
    try {
      expect(
        resolveVideoCover({ coverImagePath: "covers/u1/v1.jpg", coverFrameMs: null }),
      ).toBeUndefined();
    } finally {
      process.env.S3_BUCKET_NAME = prior;
    }
  });

  it("never reads Video.thumbnailPath as a cover", () => {
    // The in-app card image must not become a published cover: passing a row
    // that has one but no cover columns must still resolve to "no cover".
    const row = {
      coverImagePath: null,
      coverFrameMs: null,
      thumbnailPath: "thumbs/u1/v1.jpg",
    };
    expect(resolveVideoCover(row)).toBeUndefined();
  });
});
