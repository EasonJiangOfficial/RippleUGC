/**
 * Tests for lib/inspiration/video-mirror.ts — the lazy play-triggered byte
 * mirror behind app/api/inspiration/video/[id]/play/route.ts.
 *
 * Every network call and every S3 PUT is injected, so this suite never touches
 * the network and NEVER writes to the production bucket.
 *
 * The load-bearing property under test is the half-object guarantee: on every
 * rejection path (off-allowlist URL, upstream error, wrong content-type, empty
 * body, oversized by declared length, oversized by actual bytes, fetch throw)
 * `upload` must NEVER be called. That is what makes "a failed or oversized
 * download leaves nothing behind in S3" true by construction rather than by
 * cleanup — there is no partial write to clean up because there is no write.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  mirrorVideoToStorage,
  mirrorTikTokVideoToStorage,
  runVideoMirrorJob,
  isTerminalMirrorFailure,
  videoMirrorObjectKey,
  shouldEnqueueVideoMirror,
  isMirrorableSourceUrl,
  isMirrorableTikTokPageUrl,
  recordVideoMirrorOutcome,
  isFinalMirrorAttempt,
  MIRROR_MAX_BYTES,
  MIRROR_FAILURE_COOLDOWN_MS,
  TIKTOK_RESOLVE_ATTEMPTS,
  TIKTOK_RESOLVE_RETRY_DELAY_MS,
  type VideoMirrorDb,
  type VideoMirrorResult,
} from "@/lib/inspiration/video-mirror";

const CDN_URL = "https://scontent.cdninstagram.com/v/clip.mp4";

const silentLogger = { warn: () => {}, log: () => {} };

/** A real Response so `res.body` is a genuine ReadableStream, as in prod. */
function videoResponse(
  bytes: number,
  headers: Record<string, string> = {},
): Response {
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: { "content-type": "video/mp4", ...headers },
  });
}

/**
 * A response whose body streams `chunks` x 1 MiB WITHOUT allocating that much:
 * the same 1 MiB buffer is emitted repeatedly. Lets us exceed the 100 MB cap
 * for real (the counter sees >100 MB) at ~1 MiB of actual memory.
 */
function oversizedStreamingResponse(chunks: number): Response {
  const oneMiB = new Uint8Array(1024 * 1024);
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= chunks) {
        controller.close();
        return;
      }
      sent += 1;
      controller.enqueue(oneMiB);
    },
  });
  // No content-length header at all — the preflight cannot help here, so this
  // exercises the streaming counter specifically.
  return new Response(body, {
    status: 200,
    headers: { "content-type": "video/mp4" },
  });
}

function deps(res: Response | Error) {
  const upload = vi.fn().mockResolvedValue(undefined);
  const fetchImpl = vi.fn(async () => {
    if (res instanceof Error) throw res;
    return res;
  }) as unknown as typeof fetch;
  return { upload, fetchImpl, logger: silentLogger };
}

describe("videoMirrorObjectKey", () => {
  it("is deterministic for the same source + id", () => {
    expect(videoMirrorObjectKey("TREND_VIDEO", "abc", "video/mp4")).toBe(
      videoMirrorObjectKey("TREND_VIDEO", "abc", "video/mp4"),
    );
  });

  it("namespaces by source so a shared cuid cannot overwrite another table's bytes", () => {
    // cuids are not scoped per table — without the source segment a TrendVideo
    // and a PublicCreatorVideo sharing an id would collide on one object.
    expect(videoMirrorObjectKey("TREND_VIDEO", "same-id")).not.toBe(
      videoMirrorObjectKey("PUBLIC_CREATOR_VIDEO", "same-id"),
    );
  });

  it("derives the extension from the content type, defaulting to .mp4", () => {
    expect(videoMirrorObjectKey("TREND_VIDEO", "a", "video/webm")).toMatch(/\.webm$/);
    expect(videoMirrorObjectKey("TREND_VIDEO", "a", null)).toMatch(/\.mp4$/);
  });
});

describe("shouldEnqueueVideoMirror", () => {
  const now = Date.now();

  it("does NOT enqueue when the row is already mirrored", () => {
    expect(
      shouldEnqueueVideoMirror(
        { mirroredVideoKey: "inspiration/videos/TREND_VIDEO/a.mp4", videoMirrorAttemptedAt: null },
        now,
      ),
    ).toBe(false);
  });

  it("enqueues when the row has never been mirrored or attempted", () => {
    expect(
      shouldEnqueueVideoMirror({ mirroredVideoKey: null, videoMirrorAttemptedAt: null }, now),
    ).toBe(true);
  });

  it("does NOT re-enqueue a failed row inside the cooldown", () => {
    const justFailed = new Date(now - 60_000);
    expect(
      shouldEnqueueVideoMirror(
        { mirroredVideoKey: null, videoMirrorAttemptedAt: justFailed },
        now,
      ),
    ).toBe(false);
  });

  it("re-enqueues once the failure cooldown has elapsed (transient failures self-heal)", () => {
    const old = new Date(now - MIRROR_FAILURE_COOLDOWN_MS - 1);
    expect(
      shouldEnqueueVideoMirror({ mirroredVideoKey: null, videoMirrorAttemptedAt: old }, now),
    ).toBe(true);
  });
});

describe("isMirrorableSourceUrl", () => {
  it("accepts an allowlisted Instagram CDN host", () => {
    expect(isMirrorableSourceUrl(CDN_URL)).toBe(true);
  });

  it("rejects a tiktok.com page URL (the legacy postUrl-as-mediaUrl anomaly)", () => {
    expect(isMirrorableSourceUrl("https://www.tiktok.com/@x/video/123")).toBe(false);
  });

  it("rejects non-http(s) and malformed URLs", () => {
    expect(isMirrorableSourceUrl("file:///etc/passwd")).toBe(false);
    expect(isMirrorableSourceUrl("not a url")).toBe(false);
  });
});

describe("mirrorVideoToStorage — success", () => {
  it("uploads the bytes exactly once under the deterministic key", async () => {
    const d = deps(videoResponse(2048));
    const res = await mirrorVideoToStorage("TREND_VIDEO", "vid-1", CDN_URL, d);

    expect(res).toEqual({
      status: "mirrored",
      key: "inspiration/videos/TREND_VIDEO/vid-1.mp4",
      bytes: 2048,
      contentType: "video/mp4",
    });
    expect(d.upload).toHaveBeenCalledTimes(1);
    expect(d.upload).toHaveBeenCalledWith(
      "inspiration/videos/TREND_VIDEO/vid-1.mp4",
      expect.any(Buffer),
      "video/mp4",
    );
    expect((d.upload.mock.calls[0][1] as Buffer).length).toBe(2048);
  });

  it("sends a browser-realistic User-Agent (Instagram CDN 403s bot UAs)", async () => {
    const d = deps(videoResponse(16));
    await mirrorVideoToStorage("TREND_VIDEO", "vid-1", CDN_URL, d);

    const init = (d.fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1];
    expect((init.headers as Record<string, string>)["User-Agent"]).toContain("iPhone");
  });

  it("strips content-type parameters when choosing the extension", async () => {
    const d = deps(videoResponse(64, { "content-type": "video/webm; codecs=vp8" }));
    const res = await mirrorVideoToStorage("TREND_VIDEO", "vid-1", CDN_URL, d);

    expect(res.status).toBe("mirrored");
    expect(d.upload).toHaveBeenCalledWith(
      "inspiration/videos/TREND_VIDEO/vid-1.webm",
      expect.any(Buffer),
      "video/webm",
    );
  });
});

describe("mirrorVideoToStorage — every rejection path leaves NO object in S3", () => {
  it("rejects an off-allowlist URL without even fetching", async () => {
    const d = deps(videoResponse(16));
    const res = await mirrorVideoToStorage(
      "TREND_VIDEO",
      "vid-1",
      "https://evil.example.com/clip.mp4",
      d,
    );

    expect(res).toEqual({ status: "failed", reason: "url-off-allowlist" });
    expect(d.fetchImpl).not.toHaveBeenCalled();
    expect(d.upload).not.toHaveBeenCalled();
  });

  it("rejects an upstream non-OK response", async () => {
    const d = deps(new Response("nope", { status: 403 }));
    const res = await mirrorVideoToStorage("TREND_VIDEO", "vid-1", CDN_URL, d);

    expect(res).toMatchObject({ status: "failed", reason: "upstream-error", detail: "403" });
    expect(d.upload).not.toHaveBeenCalled();
  });

  it("rejects a text/html body — the legacy TikTok page-URL anomaly", async () => {
    const d = deps(
      new Response("<html></html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    );
    const res = await mirrorVideoToStorage("TREND_VIDEO", "vid-1", CDN_URL, d);

    expect(res).toMatchObject({ status: "failed", reason: "non-video-content-type" });
    expect(d.upload).not.toHaveBeenCalled();
  });

  it("rejects an empty body", async () => {
    const d = deps(videoResponse(0));
    const res = await mirrorVideoToStorage("TREND_VIDEO", "vid-1", CDN_URL, d);

    expect(res).toMatchObject({ status: "failed", reason: "empty-body" });
    expect(d.upload).not.toHaveBeenCalled();
  });

  it("rejects on the declared Content-Length preflight, before reading bytes", async () => {
    const d = deps(
      videoResponse(16, { "content-length": String(MIRROR_MAX_BYTES + 1) }),
    );
    const res = await mirrorVideoToStorage("TREND_VIDEO", "vid-1", CDN_URL, d);

    expect(res).toMatchObject({ status: "failed", reason: "too-large" });
    expect(d.upload).not.toHaveBeenCalled();
  });

  it("rejects mid-stream when the ACTUAL bytes exceed the cap (Content-Length absent/lying)", async () => {
    // 101 MiB streamed with no content-length header: the preflight cannot see
    // this, so only the running counter can stop it. This is the case that
    // would OOM a worker or leave a partial object without the cap.
    const d = deps(oversizedStreamingResponse(101));
    const res = await mirrorVideoToStorage("TREND_VIDEO", "vid-1", CDN_URL, d);

    expect(res).toMatchObject({ status: "failed", reason: "too-large" });
    expect(d.upload).not.toHaveBeenCalled();
  });

  it("rejects when the fetch itself throws (network error / timeout)", async () => {
    const d = deps(new Error("socket hang up"));
    const res = await mirrorVideoToStorage("TREND_VIDEO", "vid-1", CDN_URL, d);

    expect(res).toMatchObject({ status: "failed", reason: "fetch-failed" });
    expect(d.upload).not.toHaveBeenCalled();
  });

  it("reports an upload failure without throwing", async () => {
    const d = deps(videoResponse(32));
    d.upload.mockRejectedValueOnce(new Error("S3 down"));
    const res = await mirrorVideoToStorage("TREND_VIDEO", "vid-1", CDN_URL, d);

    expect(res).toMatchObject({ status: "failed", reason: "upload-failed" });
  });
});

describe("recordVideoMirrorOutcome", () => {
  function fakeDb() {
    return {
      trendVideo: { update: vi.fn().mockResolvedValue(undefined) },
      publicCreatorVideo: { update: vi.fn().mockResolvedValue(undefined) },
      trendingFormatExampleVideo: { update: vi.fn().mockResolvedValue(undefined) },
      platformPost: { update: vi.fn().mockResolvedValue(undefined) },
    } satisfies VideoMirrorDb;
  }

  const now = new Date("2026-07-24T12:00:00Z");

  it("writes the key + timestamp on success, and touches no other table", async () => {
    const db = fakeDb();
    await recordVideoMirrorOutcome(
      "TREND_VIDEO",
      "vid-1",
      { status: "mirrored", key: "inspiration/videos/TREND_VIDEO/vid-1.mp4" },
      db,
      now,
    );

    expect(db.trendVideo.update).toHaveBeenCalledWith({
      where: { id: "vid-1" },
      data: {
        mirroredVideoKey: "inspiration/videos/TREND_VIDEO/vid-1.mp4",
        mirroredVideoAt: now,
      },
    });
    expect(db.publicCreatorVideo.update).not.toHaveBeenCalled();
    expect(db.trendingFormatExampleVideo.update).not.toHaveBeenCalled();
  });

  it("stamps ONLY the cooldown on failure — never a mirror key", async () => {
    const db = fakeDb();
    await recordVideoMirrorOutcome("TREND_VIDEO", "vid-1", { status: "failed" }, db, now);

    expect(db.trendVideo.update).toHaveBeenCalledWith({
      where: { id: "vid-1" },
      data: { videoMirrorAttemptedAt: now },
    });
  });

  it.each([
    ["PUBLIC_CREATOR_VIDEO", "publicCreatorVideo"],
    ["TRENDING_FORMAT_EXAMPLE", "trendingFormatExampleVideo"],
    ["TREND_VIDEO", "trendVideo"],
    ["PLATFORM_POST", "platformPost"],
  ] as const)("routes %s to the %s table", async (source, table) => {
    // Dispatching to the wrong table would stamp one video's mirror key onto a
    // different row — silent cross-table corruption, so it gets its own test.
    const db = fakeDb();
    await recordVideoMirrorOutcome(source, "x", { status: "mirrored", key: "k" }, db, now);

    expect(db[table].update).toHaveBeenCalledTimes(1);
    for (const other of Object.keys(db) as Array<keyof typeof db>) {
      if (other !== table) expect(db[other].update).not.toHaveBeenCalled();
    }
  });

  // Owner 2026-10-25 ("Yes, fetch and save"): a member post opened in the coach
  // slideout is mirrored with source PLATFORM_POST. Before this source existed
  // the dispatch ended in a bare `else` -> publicCreatorVideo, which would
  // have written a member post's key onto an inspiration row.
  it("PLATFORM_POST writes platformPost.update ONLY, key + timestamp on success", async () => {
    const db = fakeDb();
    const key = videoMirrorObjectKey("PLATFORM_POST", "pp-1", "video/mp4");
    expect(key).toBe("inspiration/videos/PLATFORM_POST/pp-1.mp4");
    await recordVideoMirrorOutcome("PLATFORM_POST", "pp-1", { status: "mirrored", key }, db, now);
    expect(db.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-1" },
      data: { mirroredVideoKey: key, mirroredVideoAt: now },
    });
    expect(db.trendVideo.update).not.toHaveBeenCalled();
    expect(db.publicCreatorVideo.update).not.toHaveBeenCalled();
    expect(db.trendingFormatExampleVideo.update).not.toHaveBeenCalled();
  });

  // Owner 2026-11-04: member posts are warmed too. PlatformPost has no warm
  // column, and `videoMirrorAttemptedAt` is the click path's 24h lockout, so a
  // WARM failure must write nothing (the warm cooldown is a Redis key).
  it("PLATFORM_POST: a LIVE failure stamps the live cooldown; a WARM failure writes nothing", async () => {
    const db = fakeDb();
    await recordVideoMirrorOutcome("PLATFORM_POST", "pp-1", { status: "failed" }, db, now);
    await recordVideoMirrorOutcome("PLATFORM_POST", "pp-1", { status: "failed", warm: true }, db, now);
    expect(db.platformPost.update.mock.calls).toEqual([
      [{ where: { id: "pp-1" }, data: { videoMirrorAttemptedAt: now } }],
    ]);
    expect(db.publicCreatorVideo.update).not.toHaveBeenCalled();
  });

  it("an unknown source (forged payload) writes NO table", async () => {
    const db = fakeDb();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await recordVideoMirrorOutcome(
      "SOMETHING_ELSE" as unknown as Parameters<typeof recordVideoMirrorOutcome>[0],
      "x",
      { status: "mirrored", key: "k" },
      db,
      now,
    );
    for (const table of Object.keys(db) as Array<keyof typeof db>) {
      expect(db[table].update).not.toHaveBeenCalled();
    }
    warn.mockRestore();
  });

  it("swallows a DB write failure (the bytes are already safely in S3)", async () => {
    const db = fakeDb();
    db.trendVideo.update.mockRejectedValueOnce(new Error("db down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(
      recordVideoMirrorOutcome("TREND_VIDEO", "vid-1", { status: "mirrored", key: "k" }, db, now),
    ).resolves.toBeUndefined();

    warn.mockRestore();
  });
});

describe("isFinalMirrorAttempt", () => {
  it("is false on attempt 1 of 2 — a transient blip must not arm the cooldown", () => {
    expect(isFinalMirrorAttempt(0, 2)).toBe(false);
  });

  it("is true on the last configured attempt", () => {
    expect(isFinalMirrorAttempt(1, 2)).toBe(true);
  });

  it("treats an undefined attempts config as a single attempt", () => {
    expect(isFinalMirrorAttempt(0, undefined)).toBe(true);
  });
});

// ─── TikTok (RapidAPI resolve, then the shared direct-fetch mirror) ────────

const TIKTOK_PAGE_URL = "https://www.tiktok.com/@creator/video/7123456789012345678";
const RESOLVED_CDN_URL = "https://v16m.tiktokcdn-us.com/abc123/video.mp4";

const ORIGINAL_RAPIDAPI_KEY = process.env.RAPIDAPI_KEY;
beforeEach(() => {
  process.env.RAPIDAPI_KEY = "test-rapidapi-key";
});
afterEach(() => {
  if (ORIGINAL_RAPIDAPI_KEY === undefined) delete process.env.RAPIDAPI_KEY;
  else process.env.RAPIDAPI_KEY = ORIGINAL_RAPIDAPI_KEY;
});

/**
 * Both the RapidAPI resolve call and the byte fetch/upload are injected, so
 * nothing here touches the network, spawns a subprocess, or writes to S3. The
 * property under test is that a TikTok mirror is INDISTINGUISHABLE from an
 * Instagram one downstream once `resolve` hands back a url: same key scheme,
 * same upload call, same result shape — see {@link mirrorTikTokVideoToStorage}.
 */
function tiktokDeps(overrides: {
  resolve?: (postUrl: string, apiKey: string) => Promise<{ url: string; contentType: string } | null>;
  mirrorDirect?: (
    source: import("@/lib/inspiration/video-mirror").VideoMirrorSource,
    id: string,
    sourceUrl: string,
  ) => Promise<VideoMirrorResult>;
} = {}) {
  const resolve = vi.fn(
    overrides.resolve ??
      (async () => ({ url: RESOLVED_CDN_URL, contentType: "video/mp4" })),
  );
  const mirrorDirect = vi.fn(
    overrides.mirrorDirect ??
      (async () =>
        ({
          status: "mirrored",
          key: videoMirrorObjectKey("TREND_VIDEO", "vid-1", "video/mp4"),
          bytes: 2_108_452,
          contentType: "video/mp4",
        }) as VideoMirrorResult),
  );
  // The resolve retry loop (TIKTOK_RESOLVE_ATTEMPTS) sleeps between attempts in
  // production. Injecting an instantly-resolving sleep keeps this suite fast
  // while RECORDING the delays, so a test can assert the loop actually paced
  // itself rather than hammering RapidAPI back-to-back.
  const sleeps: number[] = [];
  const sleep = vi.fn(async (ms: number) => {
    sleeps.push(ms);
  });
  return { resolve, mirrorDirect, sleep, sleeps, logger: silentLogger };
}

describe("mirrorTikTokVideoToStorage", () => {
  it("resolves via RapidAPI, then uploads through the SAME direct-fetch mirror Instagram uses", async () => {
    const d = tiktokDeps();
    const res = await mirrorTikTokVideoToStorage(
      "TREND_VIDEO",
      "vid-1",
      TIKTOK_PAGE_URL,
      d,
    );

    expect(res).toEqual({
      status: "mirrored",
      key: "inspiration/videos/TREND_VIDEO/vid-1.mp4",
      bytes: 2_108_452,
      contentType: "video/mp4",
    });
    // Byte-identical key to what mirrorVideoToStorage produces for the same row,
    // which is what lets the play route presign one shape for both platforms.
    expect(res.status === "mirrored" && res.key).toBe(
      videoMirrorObjectKey("TREND_VIDEO", "vid-1", "video/mp4"),
    );
    // Third argument is the daily-budget TIER. A live/default mirror spends
    // against "interactive"; warm-at-ingest passes "warm" instead (see
    // lib/inspiration/warm-mirror.ts). Asserted here so the tier can never be
    // silently dropped back to resolveTikTokPlayableUrl's own default, which
    // is what made every mirror job invisible to the bulk reserve before.
    expect(d.resolve).toHaveBeenCalledWith(
      TIKTOK_PAGE_URL,
      "test-rapidapi-key",
      "interactive",
    );
    expect(d.mirrorDirect).toHaveBeenCalledWith(
      "TREND_VIDEO",
      "vid-1",
      RESOLVED_CDN_URL,
    );
  });

  it("never calls mirrorDirect when the RapidAPI resolve comes back empty", async () => {
    const d = tiktokDeps({ resolve: async () => null });
    const res = await mirrorTikTokVideoToStorage(
      "TREND_VIDEO",
      "vid-1",
      TIKTOK_PAGE_URL,
      d,
    );

    expect(res).toMatchObject({ status: "failed", reason: "fetch-failed" });
    expect(d.mirrorDirect).not.toHaveBeenCalled();
  });

  // ── in-process resolve retry ──────────────────────────────────────────────
  /**
   * The in-process resolve retry — the fix for the single largest chunk of
   * first-play latency.
 *
   * tiktok-api23's `/api/download/video` answers HTTP 204 with an empty body
   * for most calls (measured 2026-07-26 across 15 production post urls / 49
   * calls: ~24-31% per-call success, failures ~0.43 s, successes ~3.6 s) and
   * those failures are close to INDEPENDENT between calls — a tight loop
   * cleared a 204 on 4 of 4 urls within 2-4 calls. Before this loop, one 204
   * failed the whole job and the user paid the queue's fixed backoff (then
   * 10 s) with NOTHING running, for a retry worth exactly one more call.
   *
   * Two properties matter and both are asserted below: the loop must actually
   * RETRY (or ~70% of first plays regress to a doomed job), and it must be
   * BOUNDED — a retry loop that becomes a request storm would burn the daily
   * RapidAPI budget on a single unmirrorable video.
   */
  it("retries a failed resolve and succeeds without ever reaching the queue's backoff", async () => {
    let calls = 0;
    const d = tiktokDeps({
      resolve: async () => {
        calls += 1;
        // Fails twice, then answers — the exact shape measured in production.
        return calls < 3 ? null : { url: RESOLVED_CDN_URL, contentType: "video/mp4" };
      },
    });

    const res = await mirrorTikTokVideoToStorage("TREND_VIDEO", "vid-1", TIKTOK_PAGE_URL, d);

    expect(res).toMatchObject({ status: "mirrored" });
    expect(d.resolve).toHaveBeenCalledTimes(3);
    // Downloaded exactly once, from the url the successful attempt returned.
    expect(d.mirrorDirect).toHaveBeenCalledTimes(1);
    expect(d.mirrorDirect).toHaveBeenCalledWith("TREND_VIDEO", "vid-1", RESOLVED_CDN_URL);
    // Paced between attempts, not hammered: one gap per retry, no trailing gap
    // after the attempt that succeeded.
    expect(d.sleeps).toEqual([
      TIKTOK_RESOLVE_RETRY_DELAY_MS,
      TIKTOK_RESOLVE_RETRY_DELAY_MS,
    ]);
  });

  it("spends exactly TIKTOK_RESOLVE_ATTEMPTS calls before giving up — never a request storm", async () => {
    const d = tiktokDeps({ resolve: async () => null });

    const res = await mirrorTikTokVideoToStorage("TREND_VIDEO", "vid-1", TIKTOK_PAGE_URL, d);

    expect(res).toMatchObject({ status: "failed", reason: "fetch-failed" });
    // The bound is the whole point: an unbounded loop against a 6,000/day
    // RapidAPI budget would drain it on one video.
    expect(d.resolve).toHaveBeenCalledTimes(TIKTOK_RESOLVE_ATTEMPTS);
    // N attempts means N-1 gaps — never a sleep after the final failure, which
    // would just delay the honest answer.
    expect(d.sleeps).toHaveLength(TIKTOK_RESOLVE_ATTEMPTS - 1);
    expect(d.mirrorDirect).not.toHaveBeenCalled();
  });

  it("does not sleep at all when the first resolve succeeds", async () => {
    const d = tiktokDeps();

    const res = await mirrorTikTokVideoToStorage("TREND_VIDEO", "vid-1", TIKTOK_PAGE_URL, d);

    expect(res).toMatchObject({ status: "mirrored" });
    expect(d.resolve).toHaveBeenCalledTimes(1);
    // The ~31% of plays that resolve first try must pay NOTHING for the retry
    // loop existing.
    expect(d.sleep).not.toHaveBeenCalled();
  });

  it("reports how many attempts were spent, so the alert can tell bad luck from a dead endpoint", async () => {
    const d = tiktokDeps({ resolve: async () => null });

    const res = await mirrorTikTokVideoToStorage("TREND_VIDEO", "vid-1", TIKTOK_PAGE_URL, d);

    // Previously EVERY resolve failure collapsed to one opaque string, so the
    // WORKER_JOB_FAILED alert could not distinguish a one-off 204 from an
    // endpoint that is genuinely down for this post.
    expect(res).toMatchObject({
      status: "failed",
      reason: "fetch-failed",
      detail: `rapidapi download-endpoint resolve failed after ${TIKTOK_RESOLVE_ATTEMPTS} attempts`,
    });
  });

  it("does not retry the BYTE download — only the resolve", async () => {
    // A download failure is a different failure with a different fix (the
    // queue's own attempt), and re-downloading megabytes in-process is exactly
    // the bandwidth waste the retry budget is not for.
    const d = tiktokDeps({
      mirrorDirect: async () => ({ status: "failed", reason: "upstream-error", detail: "503" }),
    });

    const res = await mirrorTikTokVideoToStorage("TREND_VIDEO", "vid-1", TIKTOK_PAGE_URL, d);

    expect(res).toEqual({ status: "failed", reason: "upstream-error", detail: "503" });
    expect(d.resolve).toHaveBeenCalledTimes(1);
    expect(d.mirrorDirect).toHaveBeenCalledTimes(1);
  });

  it("never calls resolve or mirrorDirect when RAPIDAPI_KEY is not configured", async () => {
    delete process.env.RAPIDAPI_KEY;
    const d = tiktokDeps();

    const res = await mirrorTikTokVideoToStorage(
      "TREND_VIDEO",
      "vid-1",
      TIKTOK_PAGE_URL,
      d,
    );

    expect(res).toMatchObject({ status: "failed", reason: "fetch-failed" });
    expect(d.resolve).not.toHaveBeenCalled();
    expect(d.mirrorDirect).not.toHaveBeenCalled();
  });

  it("propagates whatever the direct-fetch mirror returns unchanged, including a failure", async () => {
    const d = tiktokDeps({
      mirrorDirect: async () => ({
        status: "failed",
        reason: "upload-failed",
        detail: "S3 down",
      }),
    });

    const res = await mirrorTikTokVideoToStorage(
      "PUBLIC_CREATOR_VIDEO",
      "vid-9",
      TIKTOK_PAGE_URL,
      d,
    );

    expect(res).toEqual({ status: "failed", reason: "upload-failed", detail: "S3 down" });
  });

  it("never falls back to a second engine — there is no fallback to fall back to", async () => {
    // The whole point of the owner ruling (PR #78): a RapidAPI failure is the
    // end of the road, not a signal to try something else. There is nothing in
    // MirrorTikTokVideoDeps a caller could even inject as a second engine.
    //
    // This used to be asserted as `resolve` being called exactly once, which
    // was only ever a PROXY for "nothing else was tried" — true when a single
    // resolve was all the function did. The in-process retry loop now makes
    // several resolve calls, so the ruling is asserted DIRECTLY instead, and
    // more strictly than before: every attempt goes to the SAME RapidAPI
    // resolve with the SAME page url, and no bytes are ever fetched.
    const d = tiktokDeps({ resolve: async () => null });
    await mirrorTikTokVideoToStorage("TREND_VIDEO", "vid-1", TIKTOK_PAGE_URL, d);

    expect(d.resolve.mock.calls.length).toBeGreaterThan(0);
    for (const call of d.resolve.mock.calls) {
      expect(call).toEqual([TIKTOK_PAGE_URL, "test-rapidapi-key", "interactive"]);
    }
    // No second engine, and specifically no attempt to fetch the PAGE url as
    // if it were media — the failure mode PR #78's deletion was guarding.
    expect(d.mirrorDirect).not.toHaveBeenCalled();
  });
});

describe("isMirrorableTikTokPageUrl", () => {
  it("accepts real TikTok post urls, including regional and short subdomains", () => {
    for (const url of [
      "https://www.tiktok.com/@creator/video/7123456789012345678",
      "https://tiktok.com/@creator/video/1",
      "https://vm.tiktok.com/ZM1abcdef/",
      "https://m.tiktok.com/v/1.html",
    ]) {
      expect(isMirrorableTikTokPageUrl(url)).toBe(true);
    }
  });

  it("rejects any other host, including one that merely ends in the brand", () => {
    for (const url of [
      "https://evil.example.com/@x/video/1",
      "https://nottiktok.com/@x/video/1",
      "https://tiktok.com.evil.example/@x/video/1",
      "https://www.instagram.com/reel/x/",
      "http://169.254.169.254/latest/meta-data/",
    ]) {
      expect(isMirrorableTikTokPageUrl(url)).toBe(false);
    }
  });

  it("rejects plaintext http, non-http schemes and malformed urls", () => {
    expect(isMirrorableTikTokPageUrl("http://www.tiktok.com/@x/video/1")).toBe(false);
    expect(isMirrorableTikTokPageUrl("file:///etc/passwd")).toBe(false);
    expect(isMirrorableTikTokPageUrl("javascript:alert(1)")).toBe(false);
    expect(isMirrorableTikTokPageUrl("not a url")).toBe(false);
    expect(isMirrorableTikTokPageUrl("")).toBe(false);
  });
});

describe("mirrorTikTokVideoToStorage — the pageUrl is re-validated at the point of use", () => {
  it("refuses to resolve for an off-host pageUrl, and fails TERMINALLY", async () => {
    // The url crosses a Redis job payload between the route and here, and it
    // is about to become the `url` query param on a third-party resolver
    // (tiktok-api23) — a strictly higher-stakes sink than the `fetch()` the
    // Instagram side re-validates for. A tampered or replayed job must not
    // turn RapidAPI into an arbitrary-page resolver on our dime.
    const d = tiktokDeps();

    const res = await mirrorTikTokVideoToStorage(
      "TREND_VIDEO",
      "vid-1",
      "https://evil.example.com/@x/video/1",
      d,
    );

    expect(res).toMatchObject({ status: "failed", reason: "missing-source" });
    expect(d.resolve).not.toHaveBeenCalled();
    expect(d.mirrorDirect).not.toHaveBeenCalled();
    // Terminal, so BullMQ never retries a payload that cannot become valid.
    if (res.status !== "failed") throw new Error("unreachable");
    expect(isTerminalMirrorFailure(res.reason)).toBe(true);
  });

  it("refuses a url that only LOOKS like an option, before it can reach the query string", async () => {
    const d = tiktokDeps();

    const res = await mirrorTikTokVideoToStorage(
      "PUBLIC_CREATOR_VIDEO",
      "vid-9",
      "--config-location=/etc/passwd",
      d,
    );

    expect(res).toMatchObject({ status: "failed", reason: "missing-source" });
    expect(d.resolve).not.toHaveBeenCalled();
  });

  it("lets a genuine TikTok url straight through to resolve", async () => {
    const d = tiktokDeps();

    const res = await mirrorTikTokVideoToStorage("TREND_VIDEO", "vid-1", TIKTOK_PAGE_URL, d);

    expect(res).toMatchObject({ status: "mirrored" });
    expect(d.resolve).toHaveBeenCalledTimes(1);
  });
});

describe("isTerminalMirrorFailure", () => {
  it.each([
    ["missing-source", true],
    // Every RapidAPI/fetch failure is retryable on purpose — there is no
    // positive signal (unlike the removed yt-dlp path's probe-based
    // photo/slideshow detection) that would justify calling any of these
    // permanent. A transient RapidAPI hiccup and a genuinely dead post look
    // identical from here.
    ["url-off-allowlist", false],
    ["upstream-error", false],
    ["non-video-content-type", false],
    ["empty-body", false],
    ["too-large", false],
    ["fetch-failed", false],
    ["upload-failed", false],
  ] as const)("%s → terminal=%s", (reason, expected) => {
    expect(isTerminalMirrorFailure(reason)).toBe(expected);
  });
});

describe("runVideoMirrorJob — strategy dispatch", () => {
  const MIRRORED: VideoMirrorResult = {
    status: "mirrored",
    key: "inspiration/videos/TREND_VIDEO/vid-1.mp4",
    bytes: 1024,
    contentType: "video/mp4",
  };

  function jobDeps(overrides: Partial<Record<"direct" | "tiktok", VideoMirrorResult>> = {}) {
    const db = {
      trendVideo: { update: vi.fn().mockResolvedValue(undefined) },
      publicCreatorVideo: { update: vi.fn().mockResolvedValue(undefined) },
      trendingFormatExampleVideo: { update: vi.fn().mockResolvedValue(undefined) },
      platformPost: { update: vi.fn().mockResolvedValue(undefined) },
    } satisfies VideoMirrorDb;
    const mirrorDirect = vi.fn(async () => overrides.direct ?? MIRRORED);
    const mirrorTikTok = vi.fn(async () => overrides.tiktok ?? MIRRORED);
    return { db, mirrorDirect, mirrorTikTok, logger: silentLogger };
  }

  it("routes strategy 'yt-dlp' to the TikTok path with the PAGE url", async () => {
    const d = jobDeps();
    const out = await runVideoMirrorJob(
      {
        videoId: "vid-1",
        source: "TREND_VIDEO",
        pageUrl: TIKTOK_PAGE_URL,
        strategy: "yt-dlp",
      },
      { attemptsMade: 0, configuredAttempts: 2 },
      d,
    );

    // Fourth argument is the budget tier, defaulted from the job payload.
    expect(d.mirrorTikTok).toHaveBeenCalledWith(
      "TREND_VIDEO",
      "vid-1",
      TIKTOK_PAGE_URL,
      "interactive",
    );
    expect(d.mirrorDirect).not.toHaveBeenCalled();
    expect(out).toEqual({ status: "mirrored", key: MIRRORED.key, bytes: 1024 });
  });

  // The worker (worker/video-mirror.ts) hands runVideoMirrorJob the prisma
  // client it already has, so a PLATFORM_POST job needs nothing new there:
  // these two prove both strategies resolve and record on PlatformPost only.
  it("a PLATFORM_POST TikTok job (interactive tier) records on platformPost only", async () => {
    const d = jobDeps();
    await runVideoMirrorJob(
      { videoId: "pp-1", source: "PLATFORM_POST", pageUrl: TIKTOK_PAGE_URL, strategy: "yt-dlp" },
      { attemptsMade: 0, configuredAttempts: 2 },
      d,
    );
    expect(d.mirrorTikTok).toHaveBeenCalledWith("PLATFORM_POST", "pp-1", TIKTOK_PAGE_URL, "interactive");
    expect(d.db.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-1" },
      data: expect.objectContaining({ mirroredVideoKey: MIRRORED.key }),
    });
    expect(d.db.publicCreatorVideo.update).not.toHaveBeenCalled();
    expect(d.db.trendVideo.update).not.toHaveBeenCalled();
    expect(d.db.trendingFormatExampleVideo.update).not.toHaveBeenCalled();
  });

  it("a PLATFORM_POST Instagram job's final failure arms the cooldown on platformPost only", async () => {
    const d = jobDeps({ direct: { status: "failed", reason: "upstream-error" } });
    await expect(
      runVideoMirrorJob(
        { videoId: "pp-2", source: "PLATFORM_POST", sourceUrl: CDN_URL },
        { attemptsMade: 1, configuredAttempts: 2 },
        d,
      ),
    ).rejects.toThrow(/PLATFORM_POST\/pp-2/);
    expect(d.db.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-2" },
      data: { videoMirrorAttemptedAt: expect.any(Date) },
    });
    expect(d.db.publicCreatorVideo.update).not.toHaveBeenCalled();
  });

  it("routes an ABSENT strategy to the untouched Instagram path", async () => {
    // Jobs enqueued before `strategy` existed are still sitting in Redis. If
    // this ever routes anywhere else, every in-flight Instagram mirror breaks.
    const d = jobDeps();
    await runVideoMirrorJob(
      { videoId: "vid-1", source: "TREND_VIDEO", sourceUrl: CDN_URL },
      { attemptsMade: 0, configuredAttempts: 2 },
      d,
    );

    expect(d.mirrorDirect).toHaveBeenCalledWith("TREND_VIDEO", "vid-1", CDN_URL);
    expect(d.mirrorTikTok).not.toHaveBeenCalled();
  });

  it("routes an explicit 'direct-fetch' to the Instagram path", async () => {
    const d = jobDeps();
    await runVideoMirrorJob(
      {
        videoId: "vid-1",
        source: "TREND_VIDEO",
        sourceUrl: CDN_URL,
        strategy: "direct-fetch",
      },
      { attemptsMade: 0, configuredAttempts: 2 },
      d,
    );

    expect(d.mirrorDirect).toHaveBeenCalledWith("TREND_VIDEO", "vid-1", CDN_URL);
  });

  it("records the key on success", async () => {
    const d = jobDeps();
    await runVideoMirrorJob(
      { videoId: "vid-1", source: "TREND_VIDEO", pageUrl: TIKTOK_PAGE_URL, strategy: "yt-dlp" },
      { attemptsMade: 0, configuredAttempts: 2 },
      d,
    );

    expect(d.db.trendVideo.update).toHaveBeenCalledWith({
      where: { id: "vid-1" },
      data: expect.objectContaining({ mirroredVideoKey: MIRRORED.key }),
    });
  });

  it("fails a malformed job (yt-dlp strategy with no pageUrl) terminally, without dispatching", async () => {
    const d = jobDeps();
    const out = await runVideoMirrorJob(
      { videoId: "vid-1", source: "TREND_VIDEO", strategy: "yt-dlp" },
      { attemptsMade: 0, configuredAttempts: 2 },
      d,
    );

    expect(out).toEqual({ status: "skipped", reason: "missing-source" });
    expect(d.mirrorTikTok).not.toHaveBeenCalled();
    expect(d.mirrorDirect).not.toHaveBeenCalled();
  });
});

describe("runVideoMirrorJob — retry posture", () => {
  function jobDeps(result: VideoMirrorResult) {
    const db = {
      trendVideo: { update: vi.fn().mockResolvedValue(undefined) },
      publicCreatorVideo: { update: vi.fn().mockResolvedValue(undefined) },
      trendingFormatExampleVideo: { update: vi.fn().mockResolvedValue(undefined) },
      platformPost: { update: vi.fn().mockResolvedValue(undefined) },
    } satisfies VideoMirrorDb;
    return {
      db,
      mirrorTikTok: vi.fn(async () => result),
      mirrorDirect: vi.fn(async () => result),
      logger: silentLogger,
    };
  }

  const TIKTOK_JOB = {
    videoId: "vid-1",
    source: "TREND_VIDEO",
    pageUrl: TIKTOK_PAGE_URL,
    strategy: "yt-dlp",
  } as const;

  it("does NOT throw on a terminal missing-source result, and arms the cooldown exactly once", async () => {
    // Throwing would burn both BullMQ attempts and raise a WORKER_JOB_FAILED
    // alert for a malformed payload that can never become well-formed. It is
    // not an incident.
    const d = jobDeps({ status: "failed", reason: "missing-source", detail: "no pageUrl" });
    const out = await runVideoMirrorJob(
      TIKTOK_JOB,
      { attemptsMade: 0, configuredAttempts: 2 },
      d,
    );

    expect(out).toEqual({ status: "skipped", reason: "missing-source" });
    expect(d.db.trendVideo.update).toHaveBeenCalledTimes(1);
    expect(d.db.trendVideo.update).toHaveBeenCalledWith({
      where: { id: "vid-1" },
      data: { videoMirrorAttemptedAt: expect.any(Date) },
    });
  });

  it("DOES throw on fetch-failed so BullMQ retries the ambiguous RapidAPI case", async () => {
    // A RapidAPI resolve failure and a genuinely dead post are indistinguishable
    // from here — see isTerminalMirrorFailure's doc comment — so this must retry.
    const d = jobDeps({ status: "failed", reason: "fetch-failed", detail: "rapidapi timeout" });

    await expect(
      runVideoMirrorJob(TIKTOK_JOB, { attemptsMade: 0, configuredAttempts: 2 }, d),
    ).rejects.toThrow(/fetch-failed/);
  });

  it("does not arm the cooldown on a non-final ambiguous attempt", async () => {
    const d = jobDeps({ status: "failed", reason: "fetch-failed" });

    await expect(
      runVideoMirrorJob(TIKTOK_JOB, { attemptsMade: 0, configuredAttempts: 2 }, d),
    ).rejects.toThrow();
    expect(d.db.trendVideo.update).not.toHaveBeenCalled();
  });

  it("arms the cooldown on the FINAL ambiguous attempt, then still throws", async () => {
    const d = jobDeps({ status: "failed", reason: "fetch-failed" });

    await expect(
      runVideoMirrorJob(TIKTOK_JOB, { attemptsMade: 1, configuredAttempts: 2 }, d),
    ).rejects.toThrow();
    expect(d.db.trendVideo.update).toHaveBeenCalledWith({
      where: { id: "vid-1" },
      data: { videoMirrorAttemptedAt: expect.any(Date) },
    });
  });

  it("keeps the Instagram path's throw behaviour byte-identical", async () => {
    const d = jobDeps({ status: "failed", reason: "upstream-error", detail: "403" });

    await expect(
      runVideoMirrorJob(
        { videoId: "vid-1", source: "TREND_VIDEO", sourceUrl: CDN_URL },
        { attemptsMade: 1, configuredAttempts: 2 },
        d,
      ),
    ).rejects.toThrow(
      "video mirror failed for TREND_VIDEO/vid-1: upstream-error (403)",
    );
    expect(d.db.trendVideo.update).toHaveBeenCalledTimes(1);
  });
});
