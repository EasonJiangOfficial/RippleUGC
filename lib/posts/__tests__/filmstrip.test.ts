/**
 * The cover filmstrip — the parts that decide what the creator sees and saves.
 *
 * The bug these guard against is not "ffmpeg is wrong". It is the picker
 * LYING: the old one invented a one-second track whenever the browser failed
 * to decode the video, so a thumb at 60% read "0:01" and "Use this frame"
 * happily saved an offset for a frame nobody had seen. Everything below exists
 * so that class of dishonesty cannot come back:
 *
 *   - a duration is never fabricated (`parseFilmstripProbe` returns null, and
 *     the job turns that into a terminal refusal),
 *   - offsets are the ONE source of time, so the saved value and the drawn
 *     tile cannot disagree,
 *   - a key that does not parse is not a filmstrip, so a stray object can
 *     never hand the client a made-up duration,
 *   - `-ss` stays BEFORE `-i`, which is the difference between range-reading a
 *     2 GB source and decoding it.
 */
import { describe, it, expect, vi } from "vitest";
import {
  FILMSTRIP_MAX_FRAMES,
  FILMSTRIP_MIN_FRAMES,
  FILMSTRIP_TILE_HEIGHT,
  buildFrameArgs,
  buildTileArgs,
  filmstripFrameCount,
  filmstripOffsetsMs,
  filmstripPrefix,
  filmstripStoragePath,
  filmstripTileSize,
  frameFileName,
  nearestFilmstripIndex,
  parseFilmstripKey,
  parseFilmstripProbe,
  runFilmstripJob,
  type FilmstripDeps,
} from "../filmstrip";

describe("filmstripFrameCount", () => {
  it("gives a short clip two frames per second", () => {
    expect(filmstripFrameCount(10_000)).toBe(20);
  });

  it("never drops below the floor, however short the video", () => {
    expect(filmstripFrameCount(500)).toBe(FILMSTRIP_MIN_FRAMES);
  });

  it("caps a long video rather than letting the job grow with it", () => {
    // 30 minutes at 2/sec would be 3600 seeked ffmpeg runs.
    expect(filmstripFrameCount(30 * 60 * 1000)).toBe(FILMSTRIP_MAX_FRAMES);
  });

  it("does not crash on a nonsense duration", () => {
    expect(filmstripFrameCount(0)).toBe(FILMSTRIP_MIN_FRAMES);
    expect(filmstripFrameCount(Number.NaN)).toBe(FILMSTRIP_MIN_FRAMES);
  });
});

describe("filmstripOffsetsMs", () => {
  it("samples the middle of each slice, so neither end is a black frame", () => {
    expect(filmstripOffsetsMs(1000, 4)).toEqual([125, 375, 625, 875]);
  });

  it("stays inside the video", () => {
    const durationMs = 31_400;
    const offsets = filmstripOffsetsMs(durationMs, filmstripFrameCount(durationMs));
    expect(offsets[0]).toBeGreaterThan(0);
    expect(offsets[offsets.length - 1]).toBeLessThan(durationMs);
  });

  it("produces one offset per frame", () => {
    expect(filmstripOffsetsMs(9876, 17)).toHaveLength(17);
  });
});

describe("nearestFilmstripIndex", () => {
  it("reopens on the tile closest to what was saved", () => {
    const offsets = filmstripOffsetsMs(10_000, 20);
    // 7.2 s of a 10 s / 20-tile strip is tile 14 (offset 7250).
    expect(nearestFilmstripIndex(offsets, 7200)).toBe(14);
    expect(offsets[nearestFilmstripIndex(offsets, 7200)]).toBe(7250);
  });

  it("clamps to the ends rather than going out of range", () => {
    const offsets = filmstripOffsetsMs(10_000, 20);
    expect(nearestFilmstripIndex(offsets, -5000)).toBe(0);
    expect(nearestFilmstripIndex(offsets, 999_999)).toBe(offsets.length - 1);
  });
});

describe("the storage key carries the layout", () => {
  it("round-trips duration and frame count", () => {
    const key = filmstripStoragePath("user-1", "vid-1", {
      durationMs: 31_400,
      frames: 48,
    });
    expect(key).toBe("filmstrips/user-1/vid-1.31400.48.jpg");
    expect(parseFilmstripKey(key)).toEqual({ durationMs: 31_400, frames: 48 });
  });

  it("sits under the prefix the route lists", () => {
    const key = filmstripStoragePath("user-1", "vid-1", {
      durationMs: 1000,
      frames: 8,
    });
    expect(key.startsWith(filmstripPrefix("user-1", "vid-1"))).toBe(true);
  });

  it("REFUSES a key that is not a filmstrip, rather than inventing a duration", () => {
    // The whole point: an unrelated object under the prefix must not be able
    // to hand the picker a scale it then draws a slider from.
    expect(parseFilmstripKey("filmstrips/user-1/vid-1.jpg")).toBeNull();
    expect(parseFilmstripKey("filmstrips/user-1/vid-1.abc.48.jpg")).toBeNull();
    expect(parseFilmstripKey("filmstrips/user-1/vid-1.0.48.jpg")).toBeNull();
    expect(parseFilmstripKey("filmstrips/user-1/vid-1.31400.0.jpg")).toBeNull();
    expect(parseFilmstripKey("covers/user-1/vid-1.jpg")).toBeNull();
  });
});

describe("filmstripTileSize", () => {
  it("keeps a vertical clip vertical", () => {
    expect(filmstripTileSize(1080, 1920)).toEqual({
      width: 180,
      height: FILMSTRIP_TILE_HEIGHT,
    });
  });

  it("keeps a landscape clip landscape", () => {
    expect(filmstripTileSize(1920, 1080)).toEqual({
      width: 568,
      height: FILMSTRIP_TILE_HEIGHT,
    });
  });

  it("falls back to 9:16 for a source with no usable dimensions", () => {
    expect(filmstripTileSize(0, 0).width).toBe(180);
  });

  it("always returns even dimensions, which is what the scaler wants", () => {
    expect(filmstripTileSize(1001, 1000).width % 2).toBe(0);
  });
});

describe("parseFilmstripProbe", () => {
  it("reads duration and size off a normal report", () => {
    expect(
      parseFilmstripProbe({
        format: { duration: "31.4" },
        streams: [
          { codec_type: "audio", codec_name: "aac" },
          { codec_type: "video", codec_name: "hevc", width: 1080, height: 1920 },
        ],
      }),
    ).toEqual({
      durationMs: 31_400,
      width: 1080,
      height: 1920,
      codecName: "hevc",
    });
  });

  it("reports NO duration rather than guessing one", () => {
    const probe = parseFilmstripProbe({
      streams: [{ codec_type: "video", width: 1080, height: 1920 }],
    });
    expect(probe.durationMs).toBeNull();
  });

  it("reports no video stream for an audio-only file", () => {
    const probe = parseFilmstripProbe({
      format: { duration: "12" },
      streams: [{ codec_type: "audio", codec_name: "aac" }],
    });
    expect(probe.width).toBeNull();
    expect(probe.height).toBeNull();
  });

  it("degrades instead of throwing on junk", () => {
    expect(() => parseFilmstripProbe(null)).not.toThrow();
    expect(() => parseFilmstripProbe({ streams: "nope" })).not.toThrow();
    expect(parseFilmstripProbe(null).durationMs).toBeNull();
  });
});

describe("ffmpeg arguments", () => {
  it("puts -ss BEFORE -i, so a huge source is range-read and not decoded", () => {
    const args = buildFrameArgs({
      url: "https://bucket/clip.mov",
      atMs: 7250,
      tileWidth: 180,
      tileHeight: 320,
      outputPath: "/tmp/x/f-014.jpg",
    });
    const ss = args.indexOf("-ss");
    const i = args.indexOf("-i");
    expect(ss).toBeGreaterThanOrEqual(0);
    expect(ss).toBeLessThan(i);
    expect(args[ss + 1]).toBe("7.250");
  });

  it("pads every still into the same box, so tiles cannot drift", () => {
    const args = buildFrameArgs({
      url: "u",
      atMs: 0,
      tileWidth: 180,
      tileHeight: 320,
      outputPath: "/tmp/x/f-000.jpg",
    });
    const filter = args[args.indexOf("-vf") + 1];
    expect(filter).toContain("scale=180:320:force_original_aspect_ratio=decrease");
    expect(filter).toContain("pad=180:320");
  });

  it("tiles the stills into one horizontal strip, numbered from zero", () => {
    const args = buildTileArgs({
      inputPattern: "/tmp/x/f-%03d.jpg",
      frames: 48,
      outputPath: "/tmp/x/strip.jpg",
    });
    expect(args[args.indexOf("-vf") + 1]).toBe("tile=48x1");
    expect(args[args.indexOf("-start_number") + 1]).toBe("0");
  });

  it("names frames to match the tiler's %03d pattern", () => {
    expect(frameFileName(0)).toBe("f-000.jpg");
    expect(frameFileName(47)).toBe("f-047.jpg");
  });
});

// ─── The job ────────────────────────────────────────────────────────────────

function makeDeps(over: Partial<FilmstripDeps> = {}): FilmstripDeps {
  return {
    readVideo: vi.fn(async () => ({
      userId: "user-1",
      storagePath: "videos/user-1/clip.mov",
      durationSec: null,
    })),
    downloadSource: vi.fn(async () => {}),
    probe: vi.fn(async () => ({
      format: { duration: "10" },
      streams: [
        { codec_type: "video", codec_name: "hevc", width: 1080, height: 1920 },
      ],
    })),
    runFfmpeg: vi.fn(async () => {}),
    uploadLocalFile: vi.fn(async () => {}),
    setDurationSec: vi.fn(async () => {}),
    makeTempDir: vi.fn(async () => "/tmp/strip"),
    removeTempDir: vi.fn(async () => {}),
    joinPath: (dir, name) => `${dir}/${name}`,
    ...over,
  };
}

describe("runFilmstripJob", () => {
  it("renders one still per frame plus one tile pass, and uploads the sprite", async () => {
    const deps = makeDeps();
    const outcome = await runFilmstripJob({ videoId: "vid-1" }, deps);

    expect(outcome).toEqual({
      ok: true,
      key: "filmstrips/user-1/vid-1.10000.20.jpg",
      durationMs: 10_000,
      frames: 20,
    });
    // 20 stills + 1 tile.
    expect(deps.runFfmpeg).toHaveBeenCalledTimes(21);
    expect(deps.uploadLocalFile).toHaveBeenCalledWith(
      "filmstrips/user-1/vid-1.10000.20.jpg",
      "/tmp/strip/strip.jpg",
      "image/jpeg",
    );
  });

  it("writes a NEW key and never touches the source object", async () => {
    const deps = makeDeps();
    await runFilmstripJob({ videoId: "vid-1" }, deps);
    const [key] = (deps.uploadLocalFile as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(key).toMatch(/^filmstrips\//);
    expect(key).not.toBe("videos/user-1/clip.mov");
  });

  it("corrects a null durationSec, so the cover route stops rejecting late frames", async () => {
    // `[id]/cover` refuses a frameMs past `durationSec`. A null or stale value
    // there would reject a frame the creator can plainly see in the strip.
    const deps = makeDeps();
    await runFilmstripJob({ videoId: "vid-1" }, deps);
    expect(deps.setDurationSec).toHaveBeenCalledWith("vid-1", 10);
  });

  it("keeps a finished filmstrip when the durationSec write fails", async () => {
    // The sprite is already in the bucket by then. Throwing would discard a
    // succeeded render and make the retry re-cut every frame to write one
    // number. Seen live: the write threw on an unmigrated column.
    const deps = makeDeps({
      setDurationSec: vi.fn(async () => {
        throw new Error("column does not exist");
      }),
    });
    await expect(runFilmstripJob({ videoId: "vid-1" }, deps)).resolves.toMatchObject({
      ok: true,
      key: "filmstrips/user-1/vid-1.10000.20.jpg",
    });
  });

  it("leaves a durationSec that already agrees alone", async () => {
    const deps = makeDeps({
      readVideo: vi.fn(async () => ({
        userId: "user-1",
        storagePath: "videos/user-1/clip.mov",
        durationSec: 10.2,
      })),
    });
    await runFilmstripJob({ videoId: "vid-1" }, deps);
    expect(deps.setDurationSec).not.toHaveBeenCalled();
  });

  it("REFUSES terminally when there is no video stream", async () => {
    const deps = makeDeps({
      probe: vi.fn(async () => ({
        format: { duration: "10" },
        streams: [{ codec_type: "audio", codec_name: "aac" }],
      })),
    });
    // Returned, NOT thrown: BullMQ must complete the job so the route can read
    // this verdict and the picker can refuse, instead of retrying forever
    // behind a spinner.
    await expect(runFilmstripJob({ videoId: "vid-1" }, deps)).resolves.toEqual({
      ok: false,
      reason: "no-video-stream",
    });
    expect(deps.runFfmpeg).not.toHaveBeenCalled();
  });

  it("REFUSES terminally when the duration cannot be read", async () => {
    const deps = makeDeps({
      probe: vi.fn(async () => ({
        streams: [{ codec_type: "video", width: 1080, height: 1920 }],
      })),
    });
    await expect(runFilmstripJob({ videoId: "vid-1" }, deps)).resolves.toEqual({
      ok: false,
      reason: "no-duration",
    });
    expect(deps.uploadLocalFile).not.toHaveBeenCalled();
  });

  it("refuses terminally when the video row is gone", async () => {
    const deps = makeDeps({ readVideo: vi.fn(async () => null) });
    await expect(runFilmstripJob({ videoId: "vid-1" }, deps)).resolves.toEqual({
      ok: false,
      reason: "missing-video",
    });
  });

  it("lets an INFRA failure throw, so BullMQ retries it", async () => {
    const deps = makeDeps({
      probe: vi.fn(async () => {
        throw new Error("connection reset");
      }),
    });
    await expect(runFilmstripJob({ videoId: "vid-1" }, deps)).rejects.toThrow(
      "connection reset",
    );
  });

  it("hands ffmpeg/ffprobe ONLY the local copy — never a URL", async () => {
    // The worker's static ffmpeg segfaults on any hostname (empty stderr,
    // "Command failed: …ffprobe … https://…"). Every production filmstrip
    // died that way until the source was downloaded first.
    const deps = makeDeps();
    await runFilmstripJob({ videoId: "vid-1" }, deps);
    expect(deps.downloadSource).toHaveBeenCalledWith(
      "videos/user-1/clip.mov",
      "/tmp/strip/source",
    );
    expect(deps.probe).toHaveBeenCalledWith("/tmp/strip/source");
    const ffmpegArgs = (deps.runFfmpeg as ReturnType<typeof vi.fn>).mock.calls.flat(2);
    expect(ffmpegArgs.some((a) => /^[a-z]+:\/\//i.test(String(a)))).toBe(false);
  });

  it("calls a source that is GONE from the bucket a terminal verdict, not a retry", async () => {
    // Bytes deleted (retention sweep, a removed upload): no retry can help, so
    // the picker must say so once instead of re-queuing it every cooldown.
    const gone = Object.assign(new Error("The specified key does not exist."), {
      name: "NoSuchKey",
    });
    const deps = makeDeps({ downloadSource: vi.fn(async () => { throw gone; }) });
    await expect(runFilmstripJob({ videoId: "vid-1" }, deps)).resolves.toEqual({
      ok: false,
      reason: "missing-source",
    });
    expect(deps.probe).not.toHaveBeenCalled();
    expect(deps.removeTempDir).toHaveBeenCalledWith("/tmp/strip");
  });

  it("still RETRIES a download that broke off", async () => {
    const deps = makeDeps({
      downloadSource: vi.fn(async () => { throw new Error("socket hang up"); }),
    });
    await expect(runFilmstripJob({ videoId: "vid-1" }, deps)).rejects.toThrow("socket hang up");
  });

  it("cleans the scratch directory up when a terminal verdict returns early", async () => {
    const deps = makeDeps({
      probe: vi.fn(async () => ({ streams: [{ codec_type: "audio" }] })),
    });
    await runFilmstripJob({ videoId: "vid-1" }, deps);
    expect(deps.removeTempDir).toHaveBeenCalledWith("/tmp/strip");
  });

  it("cleans the scratch directory up even when a render fails", async () => {
    const deps = makeDeps({
      runFfmpeg: vi.fn(async () => {
        throw new Error("ffmpeg exploded");
      }),
    });
    await expect(runFilmstripJob({ videoId: "vid-1" }, deps)).rejects.toThrow();
    expect(deps.removeTempDir).toHaveBeenCalledWith("/tmp/strip");
  });
});

describe("the BullMQ job id", () => {
  it("carries NO colon — BullMQ rejects one outright", async () => {
    // `Error: Custom Id cannot contain :` — thrown at add() time, which 500s
    // the route and leaves the picker spinning. Found on the first live run.
    const { filmstripJobId } = await import("@/lib/queue");
    expect(filmstripJobId("m08u62tqypgrokwe08cjwr3w")).not.toContain(":");
    expect(filmstripJobId("vid-1")).toBe("filmstrip-vid-1");
  });
});
