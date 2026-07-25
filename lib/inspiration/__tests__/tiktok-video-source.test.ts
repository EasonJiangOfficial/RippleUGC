/**
 * Tests for lib/inspiration/tiktok-video-source.ts — the yt-dlp byte source
 * behind TikTok inspiration playback.
 *
 * NOTHING here spawns a binary or touches the network. The `runYtDlp` seam is
 * injected for every behavioural test, and for the one case that must exercise
 * the REAL binary-resolution path (`binary-missing`) `child_process.execSync`
 * and `fs.existsSync` are mocked to report "no yt-dlp anywhere" — the suite
 * asserts `execFile` was never called, so a regression that reintroduces a spawn
 * fails loudly rather than silently hitting TikTok from a dev laptop.
 *
 * The format fixtures are the REAL list measured against a live TikTok post on
 * 2026-07-24 with the pinned prod binary (yt-dlp 2026.07.04). They are the
 * point of the h264 tests: TikTok serves h265 (`bytevc1_*`) renditions of the
 * same post at a HIGHER resolution than the h264 ones, and h265 does not decode
 * in most browsers — so "pick the best format" is precisely the wrong rule, and
 * the test that would catch us getting it wrong is the one that asserts a 720p
 * rendition LOSES to a 540p one.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockExecSync = vi.fn();
const mockExecFile = vi.fn();
const mockExistsSync = vi.fn();

vi.mock("child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("child_process")>();
  return {
    ...actual,
    default: actual,
    execSync: (...args: unknown[]) => mockExecSync(...args),
    execFile: (...args: unknown[]) => mockExecFile(...args),
  };
});

vi.mock("fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fs")>();
  return {
    ...actual,
    default: actual,
    existsSync: (...args: unknown[]) => mockExistsSync(...args),
  };
});

// `tiktok-video-source` imports `getYtDlpProxyArg` from the single-video
// fetcher, whose module graph pulls in the looter2 Instagram client and
// therefore lib/prisma. Stub it so importing this file never constructs a real
// Prisma client (same reason lib/scrape/__tests__/fetch-single-video.test.ts
// does it).
vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: {
      findUnique: vi.fn(async () => null),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
  },
}));

import {
  downloadTikTokVideo,
  isTerminalTikTokFailure,
  type TikTokFetchFailureReason,
} from "@/lib/inspiration/tiktok-video-source";
import {
  MIRROR_MAX_BYTES,
  isTerminalMirrorFailure,
} from "@/lib/inspiration/video-mirror";

const PAGE_URL = "https://www.tiktok.com/@creator/video/7123456789012345678";

const silentLogger = { warn: () => {}, log: () => {} };

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

const OK: Run = { code: 0, stdout: "", stderr: "" };

/**
 * The exact format list `--dump-single-json` returned for a real TikTok post on
 * 2026-07-24. Note the h265 renditions are BIGGER and one is 720p — a
 * quality-maximising selector would pick the unplayable one.
 */
const REAL_FORMATS = [
  {
    format_id: "h264_540p_428260-0",
    vcodec: "h264",
    acodec: "aac",
    ext: "mp4",
    filesize: 3_653_333,
  },
  {
    format_id: "h264_540p_1043261-0",
    vcodec: "h264",
    acodec: "aac",
    ext: "mp4",
    filesize: 8_899_673,
  },
  {
    format_id: "bytevc1_540p_597402-0",
    vcodec: "h265",
    acodec: "aac",
    ext: "mp4",
    filesize: 5_096_214,
  },
  {
    format_id: "bytevc1_720p_716944-0",
    vcodec: "h265",
    acodec: "aac",
    ext: "mp4",
    filesize: 6_115_982,
  },
];

/** A TikTok photo/slideshow post: the ONLY format is audio. */
const AUDIO_ONLY_FORMATS = [
  {
    format_id: "audio-0",
    vcodec: "none",
    acodec: "aac",
    ext: "m4a",
    filesize: 121_344,
  },
];

function probeStdout(formats: unknown[]): string {
  return JSON.stringify({
    id: "7123456789012345678",
    ext: "mp4",
    duration: 14,
    formats,
  });
}

/** Injected subprocess seam that records every argv it was handed. */
function runner(script: { probe?: Run; download?: Run } = {}) {
  const calls: string[][] = [];
  const runYtDlp = vi.fn(async (args: readonly string[]) => {
    calls.push([...args]);
    if (args.includes("--dump-single-json")) {
      return script.probe ?? { code: 0, stdout: probeStdout(REAL_FORMATS), stderr: "" };
    }
    return script.download ?? OK;
  });
  return { runYtDlp, calls };
}

function deps(
  script: { probe?: Run; download?: Run } = {},
  overrides: {
    bytes?: number;
    /** Size `stat` reports. Defaults to `bytes` — set it apart to model a
     *  stat that under-reports what the file really turned out to be. */
    statBytes?: number;
    readFileError?: Error;
    statError?: Error;
    /** Extra basenames yt-dlp left behind, appended to the unique prefix. */
    siblingSuffixes?: string[];
  } = {},
) {
  const r = runner(script);
  const bytes = overrides.bytes ?? 2_108_452;
  const readFile = vi.fn(async () => {
    if (overrides.readFileError) throw overrides.readFileError;
    return Buffer.alloc(bytes);
  });
  const statFile = vi.fn(async () => {
    if (overrides.statError) throw overrides.statError;
    return { size: overrides.statBytes ?? bytes };
  });
  const listTempFiles = vi.fn(async (_dir: string, prefix: string) =>
    (overrides.siblingSuffixes ?? []).map((suffix) => `${prefix}${suffix}`),
  );
  const cleanup = vi.fn(async () => {});
  return { ...r, readFile, statFile, listTempFiles, cleanup, logger: silentLogger };
}

/** The argv of the download invocation (the one without --dump-single-json). */
function downloadArgs(calls: string[][]): string[] {
  const found = calls.find((c) => !c.includes("--dump-single-json"));
  if (!found) throw new Error("no download invocation was made");
  return found;
}

beforeEach(() => {
  mockExecSync.mockReset();
  mockExecFile.mockReset();
  mockExistsSync.mockReset();
  delete process.env.SCRAPE_PROXY_URL;
  delete process.env.SCRAPE_PROXY_URLS;
});

afterEach(() => {
  // The whole point of the seam: no test may ever have spawned a process.
  expect(mockExecFile).not.toHaveBeenCalled();
});

describe("downloadTikTokVideo — h264 format selection", () => {
  it("picks the SMALLEST h264 rendition and never an h265 (bytevc1) one", async () => {
    const d = deps();
    const res = await downloadTikTokVideo(PAGE_URL, d);

    expect(res.status).toBe("downloaded");
    const args = downloadArgs(d.calls);
    const selector = args[args.indexOf("-f") + 1];
    expect(selector).toBe("h264_540p_428260-0");
  });

  it("does NOT pick the 720p rendition — it is h265 and would not decode in a browser", async () => {
    // The failure this guards against is a selector that maximises resolution:
    // bytevc1_720p_716944 is both the highest resolution AND unplayable.
    const d = deps();
    await downloadTikTokVideo(PAGE_URL, d);

    const args = downloadArgs(d.calls);
    expect(args.join(" ")).not.toContain("bytevc1");
    expect(args.join(" ")).not.toContain("720p");
  });

  it("rejects an h265 rendition even when it is BOTH smaller and higher-resolution", async () => {
    // In the real 2026-07-24 fixture the smallest format happens to be h264, so
    // a size-only rule would pass those tests by luck. Here the bytevc1 entries
    // are cheaper AND better on every axis except the one that matters — this is
    // the case that proves the codec whitelist, not the sort, is what saves us.
    const d = deps({
      probe: {
        code: 0,
        stderr: "",
        stdout: probeStdout([
          ...REAL_FORMATS.filter((f) => f.vcodec === "h264"),
          { ...REAL_FORMATS[2], filesize: 900_000 },
          { ...REAL_FORMATS[3], filesize: 950_000 },
        ]),
      },
    });
    await downloadTikTokVideo(PAGE_URL, d);

    const args = downloadArgs(d.calls);
    expect(args[args.indexOf("-f") + 1]).toBe("h264_540p_428260-0");
  });

  it("prefers a muxed rendition over a silent video-only one of the same size", async () => {
    const d = deps({
      probe: {
        code: 0,
        stderr: "",
        stdout: probeStdout([
          { format_id: "video-only", vcodec: "h264", acodec: "none", ext: "mp4", filesize: 100 },
          { format_id: "muxed", vcodec: "h264", acodec: "aac", ext: "mp4", filesize: 900 },
        ]),
      },
    });
    await downloadTikTokVideo(PAGE_URL, d);

    const args = downloadArgs(d.calls);
    expect(args[args.indexOf("-f") + 1]).toBe("muxed");
  });

  it("accepts the RFC 6381 codec spelling (avc1.*) other extractors emit", async () => {
    const d = deps({
      probe: {
        code: 0,
        stderr: "",
        stdout: probeStdout([
          { format_id: "avc", vcodec: "avc1.640028", acodec: "mp4a.40.2", ext: "mp4", filesize: 500 },
          { format_id: "hev", vcodec: "hev1.1.6.L93.B0", acodec: "mp4a.40.2", ext: "mp4", filesize: 100 },
        ]),
      },
    });
    await downloadTikTokVideo(PAGE_URL, d);

    const args = downloadArgs(d.calls);
    // The hev1 entry is SMALLER, so only the codec whitelist can reject it.
    expect(args[args.indexOf("-f") + 1]).toBe("avc");
  });

  it("falls back to a whitelist-shaped selector string when the probe lists no formats", async () => {
    const d = deps({
      probe: { code: 0, stderr: "", stdout: JSON.stringify({ id: "x", ext: "mp4" }) },
    });
    const res = await downloadTikTokVideo(PAGE_URL, d);

    expect(res.status).toBe("downloaded");
    const args = downloadArgs(d.calls);
    const selector = args[args.indexOf("-f") + 1];
    expect(selector).toContain("h264");
    // A blacklist ("anything but bytevc1") would be wrong: yt-dlp reports these
    // as vcodec "h265", so the string `bytevc1` never appears in the filtered
    // field at all.
    expect(selector).not.toContain("bytevc1");
    expect(args).toContain("-S");
  });
});

describe("downloadTikTokVideo — success", () => {
  it("returns the downloaded bytes as video/mp4", async () => {
    const d = deps({}, { bytes: 2_108_452 });
    const res = await downloadTikTokVideo(PAGE_URL, d);

    expect(res).toMatchObject({ status: "downloaded", contentType: "video/mp4" });
    if (res.status !== "downloaded") throw new Error("unreachable");
    expect(res.buffer.length).toBe(2_108_452);
  });

  it("invokes yt-dlp with an ARGUMENT ARRAY, never a shell string", async () => {
    // The URL comes off a Redis job payload. Array form is the injection guard:
    // the URL must be its own argv entry, never concatenated into a command.
    const hostile = `${PAGE_URL}"; rm -rf /; echo "`;
    const d = deps();
    await downloadTikTokVideo(hostile, d);

    for (const call of d.calls) {
      expect(call).toContain(hostile);
      expect(call.some((a) => a !== hostile && a.includes("rm -rf"))).toBe(false);
    }
  });

  it("passes the byte cap to yt-dlp and writes without a .part sibling", async () => {
    const d = deps();
    await downloadTikTokVideo(PAGE_URL, d);

    const args = downloadArgs(d.calls);
    expect(args).toContain("--no-part");
    expect(args[args.indexOf("--max-filesize") + 1]).toBe(String(MIRROR_MAX_BYTES));
    expect(args).toContain("--no-playlist");
  });

  it("puts a `--` terminator immediately before the url on BOTH invocations", async () => {
    // execFile-with-an-array already stops SHELL injection. `--` stops ARGUMENT
    // injection, which is a different hole: the url arrives off a Redis job
    // payload, and without the terminator one beginning with `-` is parsed by
    // yt-dlp as a flag rather than as the extraction target.
    const d = deps();
    await downloadTikTokVideo(PAGE_URL, d);

    expect(d.calls).toHaveLength(2);
    for (const call of d.calls) {
      expect(call[call.length - 1]).toBe(PAGE_URL);
      expect(call[call.length - 2]).toBe("--");
    }
  });

  it("cannot let a url beginning with `-` be parsed as a flag", async () => {
    const hostile = "--config-location=/etc/passwd";
    const d = deps();
    await downloadTikTokVideo(hostile, d);

    for (const call of d.calls) {
      // Whatever else is on the argv, the hostile value sits AFTER a `--` that
      // is genuinely present, where yt-dlp can only read it as a positional
      // URL. (`indexOf` returning -1 would satisfy a bare `toBeLessThan`, so
      // the terminator's presence is asserted explicitly first.)
      const terminator = call.indexOf("--");
      expect(terminator).toBeGreaterThanOrEqual(0);
      expect(terminator).toBeLessThan(call.indexOf(hostile));
      expect(call[call.length - 1]).toBe(hostile);
    }
  });

  it("forwards the shared SCRAPE_PROXY_URL to both invocations", async () => {
    // Railway is a datacenter IP; TikTok blocks those far harder than the
    // residential IP this path was proven against, so the proxy must reach the
    // probe as well as the download.
    process.env.SCRAPE_PROXY_URL = "http://proxy.internal:8080";
    const d = deps();
    await downloadTikTokVideo(PAGE_URL, d);

    expect(d.calls).toHaveLength(2);
    for (const call of d.calls) {
      expect(call[call.indexOf("--proxy") + 1]).toBe("http://proxy.internal:8080");
    }
  });
});

describe("downloadTikTokVideo — photo/slideshow posts are TERMINAL", () => {
  it("reports no-video-stream from the pre-flight, without attempting a download", async () => {
    const d = deps({
      probe: { code: 0, stderr: "", stdout: probeStdout(AUDIO_ONLY_FORMATS) },
    });
    const res = await downloadTikTokVideo(PAGE_URL, d);

    expect(res).toMatchObject({ status: "failed", reason: "no-video-stream" });
    // Only the probe ran — a doomed download is never even attempted.
    expect(d.calls).toHaveLength(1);
    expect(d.readFile).not.toHaveBeenCalled();
  });

  it("does NOT call it no-video-stream when the probe told us NOTHING — absence of evidence is not evidence", async () => {
    // The unsound rule this replaces was "the probe didn't show a video
    // stream ⇒ photo post". A probe with no `formats[]` at all satisfies that,
    // and it is the SAME condition that sends the download through the
    // fallback selector — so a perfectly good h264 post whose probe came back
    // thin was handed a TERMINAL verdict and blacklisted forever.
    const d = deps({
      probe: { code: 0, stderr: "", stdout: JSON.stringify({ id: "x" }) },
      download: {
        code: 1,
        stdout: "",
        stderr: "ERROR: [TikTok] 712: Requested format is not available",
      },
    });
    const res = await downloadTikTokVideo(PAGE_URL, d);

    expect(res).toMatchObject({ status: "failed", reason: "download-failed" });
    if (res.status !== "failed") throw new Error("unreachable");
    expect(isTerminalTikTokFailure(res.reason)).toBe(false);
  });

  it("stays retryable when every format's vcodec is unknown (absent/non-string)", async () => {
    const d = deps({
      probe: {
        code: 0,
        stderr: "",
        stdout: probeStdout([
          { format_id: "a", acodec: "aac", ext: "mp4", filesize: 100 },
          { format_id: "b", vcodec: 42, acodec: "aac", ext: "mp4", filesize: 200 },
        ]),
      },
      download: {
        code: 1,
        stdout: "",
        stderr: "ERROR: Requested format is not available",
      },
    });
    const res = await downloadTikTokVideo(PAGE_URL, d);

    expect(res).toMatchObject({ status: "failed", reason: "download-failed" });
  });

  it("DOES call it no-video-stream on POSITIVE evidence: an explicit vcodec:none plus yt-dlp's own refusal", async () => {
    // The partial shape `isAudioOnly` deliberately refuses to act on alone
    // (one format explicitly audio, the rest unknown). Combined with yt-dlp
    // answering "no format available", that IS a sound terminal verdict.
    const d = deps({
      probe: {
        code: 0,
        stderr: "",
        stdout: probeStdout([
          { format_id: "audio-0", vcodec: "none", acodec: "aac", ext: "m4a", filesize: 121_344 },
          { format_id: "mystery", acodec: "aac", ext: "m4a", filesize: 4 },
        ]),
      },
      download: {
        code: 1,
        stdout: "",
        stderr: "ERROR: [TikTok] 712: Requested format is not available",
      },
    });
    const res = await downloadTikTokVideo(PAGE_URL, d);

    expect(res).toMatchObject({ status: "failed", reason: "no-video-stream" });
    if (res.status !== "failed") throw new Error("unreachable");
    expect(isTerminalTikTokFailure(res.reason)).toBe(true);
  });

  it("does NOT call it no-video-stream when the probe proved a video stream exists", async () => {
    // A stale format id between the two calls looks identical on stderr. Calling
    // that terminal would permanently blacklist a perfectly good video.
    const d = deps({
      download: {
        code: 1,
        stdout: "",
        stderr: "ERROR: [TikTok] 712: Requested format is not available",
      },
    });
    const res = await downloadTikTokVideo(PAGE_URL, d);

    expect(res).toMatchObject({ status: "failed", reason: "download-failed" });
    if (res.status !== "failed") throw new Error("unreachable");
    expect(isTerminalTikTokFailure(res.reason)).toBe(false);
  });

  it("treats an all-h265 post as a retryable download failure, never a silent h265 mirror", async () => {
    const d = deps({
      probe: {
        code: 0,
        stderr: "",
        stdout: probeStdout(REAL_FORMATS.filter((f) => f.vcodec === "h265")),
      },
      download: {
        code: 1,
        stdout: "",
        stderr: "ERROR: Requested format is not available",
      },
    });
    const res = await downloadTikTokVideo(PAGE_URL, d);

    expect(res).toMatchObject({ status: "failed", reason: "download-failed" });
  });
});

describe("downloadTikTokVideo — the deleted-vs-IP-blocked ambiguity stays retryable", () => {
  it("classifies 'Your IP address is blocked' as extract-failed, NOT terminal", async () => {
    // Measured: this exact message is returned for a genuinely deleted post AND
    // for a real IP block. It is not safe to read as "permanently dead".
    const d = deps({
      probe: {
        code: 1,
        stdout: "",
        stderr:
          "ERROR: [TikTok] 7123456789012345678: Your IP address is blocked from accessing this post",
      },
    });
    const res = await downloadTikTokVideo(PAGE_URL, d);

    expect(res).toMatchObject({ status: "failed", reason: "extract-failed" });
    if (res.status !== "failed") throw new Error("unreachable");
    expect(res.detail).toContain("Your IP address is blocked");
    expect(isTerminalTikTokFailure(res.reason)).toBe(false);
    expect(d.calls).toHaveLength(1);
  });

  it("classifies unparseable probe JSON as extract-failed", async () => {
    const d = deps({ probe: { code: 0, stdout: "<!doctype html>", stderr: "" } });
    const res = await downloadTikTokVideo(PAGE_URL, d);

    expect(res).toMatchObject({ status: "failed", reason: "extract-failed" });
  });
});

describe("downloadTikTokVideo — size and timeout bounds", () => {
  it("classifies yt-dlp's own --max-filesize abort as too-large", async () => {
    const d = deps({
      download: {
        code: 1,
        stdout: "",
        stderr:
          "ERROR: File is larger than max-filesize (209715200 bytes > 104857600 bytes). Aborting.",
      },
    });
    const res = await downloadTikTokVideo(PAGE_URL, d);

    expect(res).toMatchObject({ status: "failed", reason: "too-large" });
    expect(d.readFile).not.toHaveBeenCalled();
  });

  it("rejects an oversized file on its REAL size, without ever reading it into memory", async () => {
    // The bug this locks: the cap used to be enforced on `buffer.length` AFTER
    // `readFile` had already loaded the whole file. `--max-filesize` is
    // bypassable whenever the server declares no length, so that path is
    // reachable — and reading a multi-GB file to discover it is too big is the
    // exact worker OOM `readCappedBody` streams to avoid on the Instagram side.
    const d = deps({}, { bytes: MIRROR_MAX_BYTES + 1 });
    const res = await downloadTikTokVideo(PAGE_URL, d);

    expect(res).toMatchObject({
      status: "failed",
      reason: "too-large",
      detail: String(MIRROR_MAX_BYTES + 1),
    });
    expect(d.statFile).toHaveBeenCalledTimes(1);
    expect(d.readFile).not.toHaveBeenCalled();
  });

  it("still re-checks the in-memory length when stat under-reports", async () => {
    // Belt and braces: the bytes we hold are the bytes the caller uploads, so
    // a stat that raced the writer must not become an oversized upload.
    const d = deps({}, { bytes: MIRROR_MAX_BYTES + 1, statBytes: 1_024 });
    const res = await downloadTikTokVideo(PAGE_URL, d);

    expect(res).toMatchObject({
      status: "failed",
      reason: "too-large",
      detail: String(MIRROR_MAX_BYTES + 1),
    });
    expect(d.readFile).toHaveBeenCalledTimes(1);
  });

  it("reports download-failed without reading when the output file is not there at all", async () => {
    const d = deps({}, { statError: new Error("ENOENT: no such file") });
    const res = await downloadTikTokVideo(PAGE_URL, d);

    expect(res).toMatchObject({ status: "failed", reason: "download-failed" });
    expect(d.readFile).not.toHaveBeenCalled();
  });

  it("classifies a killed subprocess as timeout, at the probe and at the download", async () => {
    const probeKilled = deps({ probe: { code: 124, stdout: "", stderr: "" } });
    expect(await downloadTikTokVideo(PAGE_URL, probeKilled)).toMatchObject({
      status: "failed",
      reason: "timeout",
    });

    const downloadKilled = deps({ download: { code: 124, stdout: "", stderr: "" } });
    expect(await downloadTikTokVideo(PAGE_URL, downloadKilled)).toMatchObject({
      status: "failed",
      reason: "timeout",
    });
  });

  it("reports download-failed when yt-dlp exits 0 but wrote nothing readable", async () => {
    const d = deps({}, { readFileError: new Error("ENOENT: no such file") });
    const res = await downloadTikTokVideo(PAGE_URL, d);

    expect(res).toMatchObject({ status: "failed", reason: "download-failed" });
  });

  it("reports download-failed on a zero-byte output file", async () => {
    const d = deps({}, { bytes: 0 });
    const res = await downloadTikTokVideo(PAGE_URL, d);

    expect(res).toMatchObject({ status: "failed", reason: "download-failed" });
  });
});

describe("downloadTikTokVideo — temp files never leak", () => {
  it("unlinks the temp file on SUCCESS", async () => {
    const d = deps();
    const res = await downloadTikTokVideo(PAGE_URL, d);

    expect(res.status).toBe("downloaded");
    expect(d.cleanup).toHaveBeenCalledTimes(1);
    const outPath = downloadArgs(d.calls)[downloadArgs(d.calls).indexOf("-o") + 1];
    expect(d.cleanup).toHaveBeenCalledWith(outPath);
  });

  it("unlinks the temp file on FAILURE too — a leaking worker fills its disk in a day", async () => {
    const d = deps({ download: { code: 1, stdout: "", stderr: "ERROR: boom" } });
    const res = await downloadTikTokVideo(PAGE_URL, d);

    expect(res.status).toBe("failed");
    expect(d.cleanup).toHaveBeenCalledTimes(1);
  });

  it("unlinks even when the failure happened before any download was attempted", async () => {
    const d = deps({ probe: { code: 1, stdout: "", stderr: "ERROR: nope" } });
    await downloadTikTokVideo(PAGE_URL, d);

    expect(d.cleanup).toHaveBeenCalledTimes(1);
  });

  it("does not let a cleanup error mask the real result", async () => {
    const d = deps();
    d.cleanup.mockRejectedValueOnce(new Error("EBUSY"));

    await expect(downloadTikTokVideo(PAGE_URL, d)).resolves.toMatchObject({
      status: "downloaded",
    });
  });

  it("unlinks the file yt-dlp ACTUALLY wrote when it chose a different container", async () => {
    // The leak this locks: `-o <prefix>.mp4` is a request, not a guarantee —
    // a remux picks its own container and yt-dlp exits 0 having written
    // `<prefix>.mkv`. Unlinking only the templated path left that file on the
    // worker's disk forever, which is precisely what the `finally` exists to
    // prevent. The comment in the source predicted this case; the cleanup
    // didn't cover it.
    const d = deps({}, { siblingSuffixes: [".mkv"] });
    await downloadTikTokVideo(PAGE_URL, d);

    const outPath = downloadArgs(d.calls)[downloadArgs(d.calls).indexOf("-o") + 1];
    const prefix = outPath.replace(/\.mp4$/, "");
    expect(d.cleanup).toHaveBeenCalledWith(outPath);
    expect(d.cleanup).toHaveBeenCalledWith(`${prefix}.mkv`);
    expect(d.cleanup).toHaveBeenCalledTimes(2);
  });

  it("sweeps leftovers on the FAILURE path too, and scopes the sweep to this job's prefix", async () => {
    const d = deps(
      { download: { code: 1, stdout: "", stderr: "ERROR: boom" } },
      { siblingSuffixes: [".webm", ".mp4.part"] },
    );
    await downloadTikTokVideo(PAGE_URL, d);

    const outPath = downloadArgs(d.calls)[downloadArgs(d.calls).indexOf("-o") + 1];
    const prefix = outPath.replace(/\.mp4$/, "");
    // The prefix is a per-call UUID, so the sweep can never touch another
    // concurrent job's temp file.
    expect(d.listTempFiles).toHaveBeenCalledWith(expect.any(String), prefix.split("/").pop());
    expect(d.cleanup).toHaveBeenCalledTimes(3);
    for (const suffix of [".mp4", ".webm", ".mp4.part"]) {
      expect(d.cleanup).toHaveBeenCalledWith(`${prefix}${suffix}`);
    }
  });

  it("does not let a failure to LIST leftovers mask the real result", async () => {
    const d = deps();
    d.listTempFiles.mockRejectedValueOnce(new Error("EACCES"));

    await expect(downloadTikTokVideo(PAGE_URL, d)).resolves.toMatchObject({
      status: "downloaded",
    });
    // The templated path is still unlinked even when the sweep cannot run.
    expect(d.cleanup).toHaveBeenCalledTimes(1);
  });

  it("uses a unique temp path per call so two concurrent jobs cannot collide", async () => {
    const a = deps();
    const b = deps();
    await downloadTikTokVideo(PAGE_URL, a);
    await downloadTikTokVideo(PAGE_URL, b);

    const pathA = downloadArgs(a.calls)[downloadArgs(a.calls).indexOf("-o") + 1];
    const pathB = downloadArgs(b.calls)[downloadArgs(b.calls).indexOf("-o") + 1];
    expect(pathA).not.toBe(pathB);
  });
});

describe("downloadTikTokVideo — missing binary", () => {
  it("returns binary-missing without throwing and without spawning anything", async () => {
    mockExecSync.mockImplementation(() => {
      throw new Error("which: no yt-dlp");
    });
    mockExistsSync.mockReturnValue(false);

    // NO runYtDlp seam — this is the one test that exercises real binary
    // resolution (PATH, then the /tmp fallback, same as worker/scrape.ts).
    const res = await downloadTikTokVideo(PAGE_URL, { logger: silentLogger });

    expect(res).toEqual({ status: "failed", reason: "binary-missing" });
    expect(mockExistsSync).toHaveBeenCalledWith("/tmp/yt-dlp");
  });
});

describe("isTerminalTikTokFailure", () => {
  it.each([
    ["no-video-stream", true],
    ["extract-failed", false],
    ["too-large", false],
    ["timeout", false],
    ["download-failed", false],
    ["binary-missing", false],
  ] as const)("%s → terminal=%s", (reason, expected) => {
    expect(isTerminalTikTokFailure(reason)).toBe(expected);
  });

  it("agrees with the mirror-wide predicate for every TikTok reason", () => {
    // Two predicates over overlapping vocabularies is exactly the shape that
    // drifts silently: one says "don't retry", the other retries anyway.
    const reasons: TikTokFetchFailureReason[] = [
      "no-video-stream",
      "extract-failed",
      "too-large",
      "timeout",
      "download-failed",
      "binary-missing",
    ];
    for (const reason of reasons) {
      expect(isTerminalMirrorFailure(reason)).toBe(isTerminalTikTokFailure(reason));
    }
  });
});
