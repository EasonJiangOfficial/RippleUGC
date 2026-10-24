/**
 * Rendering a CROPPED frame at publish time.
 *
 * Two things must hold, and they pull in opposite directions:
 *   1. a cover the creator ZOOMED must publish as an image, because a
 *      `thumbnail_timestamp_ms` cannot carry a crop and the platform would
 *      re-decide the framing — the original complaint, reproduced;
 *   2. a cover with NO crop must publish EXACTLY as it did before this
 *      feature, because every row written before 2026-09-01 is one of those
 *      and none of them may change behaviour.
 */
import { describe, it, expect, vi } from "vitest";
import {
  applyCoverCrop,
  buildCoverCropArgs,
  renderCoverStill,
  renderedCoverStoragePath,
  type CoverRenderDeps,
  type CoverRenderVideo,
} from "@/lib/posts/cover-render";

const VIDEO: CoverRenderVideo = {
  id: "vid-1",
  userId: "user-1",
  storagePath: "videos/user-1/clip.mp4",
  coverFrameMs: 2500,
  coverCrop: { z: 2, x: 0.25, y: 0.75 },
};

function deps(over: Partial<CoverRenderDeps> = {}): CoverRenderDeps {
  return {
    downloadSource: vi.fn(async () => {}),
    probe: vi.fn(async () => ({
      format: { duration: "10.0" },
      streams: [{ codec_type: "video", width: 1080, height: 1920 }],
    })),
    runFfmpeg: vi.fn(async () => {}),
    uploadLocalFile: vi.fn(async () => {}),
    objectExists: vi.fn(async () => false),
    publicUrl: (key: string) => `https://bucket/${key}`,
    makeTempDir: vi.fn(async () => "/tmp/cover"),
    removeTempDir: vi.fn(async () => {}),
    joinPath: (dir: string, name: string) => `${dir}/${name}`,
    ...over,
  };
}

describe("a cover with no crop is left completely alone", () => {
  it("returns the frame cover untouched, and runs no ffmpeg at all", async () => {
    const d = deps();
    const base = { frameMs: 2500 } as const;
    const out = await applyCoverCrop(base, { ...VIDEO, coverCrop: null }, d);
    expect(out).toBe(base);
    expect(d.runFfmpeg).not.toHaveBeenCalled();
    expect(d.downloadSource).not.toHaveBeenCalled();
  });

  it("treats a stored z = 1 as no crop — zooming back out really is unchanged", async () => {
    const d = deps();
    const base = { frameMs: 2500 } as const;
    const out = await applyCoverCrop(base, { ...VIDEO, coverCrop: { z: 1, x: 0, y: 1 } }, d);
    expect(out).toBe(base);
    expect(d.runFfmpeg).not.toHaveBeenCalled();
  });

  it("leaves 'no cover at all' as no cover", async () => {
    const d = deps();
    expect(await applyCoverCrop(undefined, VIDEO, d)).toBeUndefined();
    expect(d.runFfmpeg).not.toHaveBeenCalled();
  });

  it("never touches an UPLOADED image — sharp already cropped those bytes", async () => {
    const d = deps();
    const base = { imageUrl: "https://bucket/covers/user-1/vid-1.jpg" } as const;
    const out = await applyCoverCrop(base, VIDEO, d);
    expect(out).toBe(base);
    expect(d.runFfmpeg).not.toHaveBeenCalled();
  });
});

describe("a zoomed frame becomes an image, cropped where the creator put it", () => {
  it("renders, uploads and returns the image URL instead of the timestamp", async () => {
    const d = deps();
    const out = await applyCoverCrop({ frameMs: 2500 }, VIDEO, d);
    const key = renderedCoverStoragePath(
      "user-1",
      "vid-1",
      2500,
      { z: 2, x: 0.25, y: 0.75 },
    );
    expect(out).toEqual({ imageUrl: `https://bucket/${key}` });
    expect(d.uploadLocalFile).toHaveBeenCalledWith(key, "/tmp/cover/cover.jpg", "image/jpeg");
  });

  it("crops the rectangle the picker was showing, at the frame that was picked", async () => {
    const d = deps();
    await applyCoverCrop({ frameMs: 2500 }, VIDEO, d);
    const args = (d.runFfmpeg as ReturnType<typeof vi.fn>).mock.calls[0][0] as string[];
    // 1080x1920 at z = 2, x = 0.25, y = 0.75. The left offset floors to an
    // even 134 (135 is odd, and ffmpeg wants even sides).
    expect(args).toContain("crop=540:960:134:720,scale='min(1080,iw)':-2");
    // The seek is an INPUT seek, so it range-reads instead of decoding the file.
    expect(args.indexOf("-ss")).toBeLessThan(args.indexOf("-i"));
    expect(args[args.indexOf("-ss") + 1]).toBe("2.500");
  });

  it("reuses an already-rendered crop, so a retry costs nothing", async () => {
    const d = deps({ objectExists: vi.fn(async () => true) });
    const out = await applyCoverCrop({ frameMs: 2500 }, VIDEO, d);
    expect(out).toMatchObject({ imageUrl: expect.stringContaining("covers/user-1/vid-1.") });
    expect(d.runFfmpeg).not.toHaveBeenCalled();
  });

  it("always cleans up its temp directory, even when ffmpeg throws", async () => {
    const d = deps({
      runFfmpeg: vi.fn(async () => {
        throw new Error("boom");
      }),
    });
    await applyCoverCrop({ frameMs: 2500 }, VIDEO, d);
    expect(d.removeTempDir).toHaveBeenCalledWith("/tmp/cover");
  });
});

describe("a render that fails degrades to the uncropped frame, never to a wrong one", () => {
  it("falls back and says so, rather than failing the publish", async () => {
    const warn = vi.fn();
    const d = deps({
      runFfmpeg: vi.fn(async () => {
        throw new Error("ffmpeg exploded");
      }),
    });
    const base = { frameMs: 2500 } as const;
    expect(await applyCoverCrop(base, VIDEO, d, warn)).toBe(base);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("uncropped frame"));
  });

  it("falls back when the source has no readable video stream", async () => {
    const d = deps({ probe: vi.fn(async () => ({ streams: [] })) });
    const base = { frameMs: 2500 } as const;
    expect(await applyCoverCrop(base, VIDEO, d)).toBe(base);
  });

  it("falls back when the bucket cannot produce a public URL", async () => {
    const d = deps({ publicUrl: () => null });
    const base = { frameMs: 2500 } as const;
    expect(await applyCoverCrop(base, VIDEO, d)).toBe(base);
  });
});

describe("the key is the crop", () => {
  it("gives two framings of one frame two keys, so a stale render cannot win", () => {
    const a = renderedCoverStoragePath("u", "v", 1000, { z: 2, x: 0.5, y: 0.5 });
    const b = renderedCoverStoragePath("u", "v", 1000, { z: 3, x: 0.5, y: 0.5 });
    expect(a).not.toBe(b);
    // And neither is the uploaded-cover key, which stays exactly where it was.
    expect(a).not.toBe("covers/u/v.jpg");
  });
});

describe("the ffmpeg arguments never enlarge", () => {
  it("caps the scale at the source width instead of upscaling", () => {
    const args = buildCoverCropArgs({
      url: "https://signed",
      atMs: 0,
      rect: { left: 0, top: 0, width: 100, height: 178 },
      outputPath: "/tmp/o.jpg",
    });
    expect(args.join(" ")).toContain("scale='min(1080,iw)':-2");
  });
});

/**
 * The BOOSTED rail's entry point. A partner cannot decode a millisecond
 * offset, so the frame must become a JPEG whether or not the creator zoomed —
 * which is the one behaviour `applyCoverCrop` deliberately does NOT have.
 */
describe("renderCoverStill — an image for a human, for every framing", () => {
  it("renders an UNCROPPED frame too, at the z = 1 key", async () => {
    const d = deps();
    const key = await renderCoverStill(
      { ...VIDEO, coverFrameMs: 2500, coverCrop: null },
      d,
    );
    expect(key).toBe(
      renderedCoverStoragePath(VIDEO.userId, VIDEO.id, 2500, {
        z: 1,
        x: 0.5,
        y: 0.5,
      }),
    );
    expect(d.runFfmpeg).toHaveBeenCalledTimes(1);
    expect(d.uploadLocalFile).toHaveBeenCalledWith(key, "/tmp/cover/cover.jpg", "image/jpeg");
    // A local copy, never a URL: the worker's static ffmpeg segfaults on DNS.
    expect(d.downloadSource).toHaveBeenCalledWith(VIDEO.storagePath, "/tmp/cover/source");
    expect(d.probe).toHaveBeenCalledWith("/tmp/cover/source");
    expect((d.runFfmpeg as ReturnType<typeof vi.fn>).mock.calls[0][0]).toContain(
      "/tmp/cover/source",
    );
  });

  it("gives a CROPPED frame its own key, so the two can never be confused", async () => {
    const crop = { z: 1.8, x: 0.31, y: 0.62 };
    const cropped = await renderCoverStill(
      { ...VIDEO, coverFrameMs: 2500, coverCrop: crop },
      deps(),
    );
    expect(cropped).toBe(
      renderedCoverStoragePath(VIDEO.userId, VIDEO.id, 2500, crop),
    );
    expect(cropped).not.toBe(
      renderedCoverStoragePath(VIDEO.userId, VIDEO.id, 2500, {
        z: 1,
        x: 0.5,
        y: 0.5,
      }),
    );
  });

  it("costs one HEAD and no ffmpeg when the still is already in the bucket", async () => {
    const d = deps({ objectExists: vi.fn(async () => true) });
    await renderCoverStill({ ...VIDEO, coverFrameMs: 2500, coverCrop: null }, d);
    expect(d.runFfmpeg).not.toHaveBeenCalled();
    expect(d.downloadSource).not.toHaveBeenCalled();
  });

  it("refuses a video with no frame rather than inventing one", async () => {
    await expect(
      renderCoverStill({ ...VIDEO, coverFrameMs: null }, deps()),
    ).rejects.toThrow(/no cover frame/);
  });
});
