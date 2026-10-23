/**
 * lib/inspiration/native-captions.ts — the zero-ASR rung.
 *
 * Two things have to hold or this rung is worse than not having it:
 *   1. the parser must produce a transcript a human would recognise — no
 *      timestamps, no cue numbers, and NO doubled words from YouTube's
 *      rolling auto-subs;
 *   2. "no captions" must be a silent fall-through, never an error and never
 *      a spawn on a runtime with no yt-dlp binary — roughly half of sampled
 *      TikToks have no track at all, and Instagram never does.
 *
 * The real WebVTT fixture below is the head of a live TikTok ASR track
 * fetched 2026-09-03 (video 7681028281126194446).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { fetchTikTokCaptionTrackUrlMock } = vi.hoisted(() => ({
  fetchTikTokCaptionTrackUrlMock: vi.fn(),
}));
vi.mock("@/lib/scrape/tiktok-inspiration", () => ({
  fetchTikTokCaptionTrackUrl: fetchTikTokCaptionTrackUrlMock,
}));

const execFileMock = vi.hoisted(() => vi.fn());
vi.mock("child_process", () => ({ execFile: execFileMock }));

import {
  parseCaptionTranscript,
  tikTokVideoIdFromUrl,
  isYouTubeUrl,
  fetchNativeCaptionTranscript,
} from "@/lib/inspiration/native-captions";

const TIKTOK_VTT = `WEBVTT


00:00:00.000 --> 00:00:02.820
They wanna see if my professor uses AI to grade my essays.

00:00:02.821 --> 00:00:04.341
Because I know his lazy ass isn't.

00:00:04.342 --> 00:00:05.261
And this is how I'm gonna do it.
`;

describe("parseCaptionTranscript", () => {
  it("turns a real TikTok WebVTT track into plain prose", () => {
    expect(parseCaptionTranscript(TIKTOK_VTT)).toBe(
      "They wanna see if my professor uses AI to grade my essays. " +
        "Because I know his lazy ass isn't. And this is how I'm gonna do it.",
    );
  });

  it("collapses YouTube's rolling repeats instead of doubling every word", () => {
    // Auto-subs repeat the previous cue's tail so the caption scrolls. Left
    // alone, this transcript would say "hello there" twice.
    const rolling = `WEBVTT
Kind: captions
Language: en

00:00:01.000 --> 00:00:03.000
hello there

00:00:03.000 --> 00:00:05.000
hello there
general kenobi
`;
    expect(parseCaptionTranscript(rolling)).toBe("hello there general kenobi");
  });

  it("keeps a line genuinely repeated later in the video", () => {
    const vtt = `WEBVTT

00:00:01.000 --> 00:00:02.000
stop

00:00:02.000 --> 00:00:03.000
right there

00:00:03.000 --> 00:00:04.000
stop
`;
    expect(parseCaptionTranscript(vtt)).toBe("stop right there stop");
  });

  it("strips SRT cue numbers, comma timings and inline markup", () => {
    const srt = `1
00:00:01,000 --> 00:00:02,000
<c.colorE5E5E5>first</c> line

2
00:00:02,000 --> 00:00:03,000
<00:00:02.500>second line
`;
    expect(parseCaptionTranscript(srt)).toBe("first line second line");
  });

  it("drops NOTE / STYLE blocks whole, not just their header line", () => {
    const vtt = `WEBVTT

NOTE
this is a comment
spanning two lines

00:00:01.000 --> 00:00:02.000
only this survives
`;
    expect(parseCaptionTranscript(vtt)).toBe("only this survives");
  });

  it("returns an empty string for a file with no speech", () => {
    expect(parseCaptionTranscript("WEBVTT\n\n")).toBe("");
  });
});

describe("url helpers", () => {
  it("extracts a TikTok video id", () => {
    expect(
      tikTokVideoIdFromUrl("https://www.tiktok.com/@who/video/7681028281126194446"),
    ).toBe("7681028281126194446");
  });

  it("returns null for a non-TikTok url", () => {
    expect(tikTokVideoIdFromUrl("https://www.instagram.com/reel/ABC/")).toBeNull();
  });

  it("recognises youtube.com and youtu.be", () => {
    expect(isYouTubeUrl("https://www.youtube.com/shorts/abc")).toBe(true);
    expect(isYouTubeUrl("https://youtu.be/abc")).toBe(true);
    expect(isYouTubeUrl("https://www.tiktok.com/@a/video/1")).toBe(false);
  });
});

describe("fetchNativeCaptionTranscript", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.RAPIDAPI_KEY = "rapid-test";
  });
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("returns the parsed TikTok track when one exists", async () => {
    fetchTikTokCaptionTrackUrlMock.mockResolvedValue({
      url: "https://cdn.example/track.vtt",
      languageCodeName: "eng-US",
      format: "webvtt",
    });
    global.fetch = vi.fn().mockResolvedValue(
      new Response(TIKTOK_VTT, {
        status: 200,
        headers: { "content-type": "text/vtt" },
      }),
    ) as unknown as typeof fetch;

    const out = await fetchNativeCaptionTranscript(
      "https://www.tiktok.com/@who/video/7681028281126194446",
      { allowYtDlp: false },
    );
    expect(out).toContain("They wanna see if my professor");
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it("falls through (null) when the video has no track — the ~50% case", async () => {
    fetchTikTokCaptionTrackUrlMock.mockResolvedValue(null);
    const out = await fetchNativeCaptionTranscript(
      "https://www.tiktok.com/@who/video/7681129246835723533",
      { allowYtDlp: false },
    );
    expect(out).toBeNull();
  });

  it("falls through when the caption URL has expired, without throwing", async () => {
    fetchTikTokCaptionTrackUrlMock.mockResolvedValue({
      url: "https://cdn.example/expired.vtt",
      languageCodeName: "eng-US",
      format: "webvtt",
    });
    global.fetch = vi
      .fn()
      .mockRejectedValue(new Error("socket hang up")) as unknown as typeof fetch;

    await expect(
      fetchNativeCaptionTranscript("https://www.tiktok.com/@who/video/1234567", {
        allowYtDlp: false,
      }),
    ).resolves.toBeNull();
  });

  it("never touches the network for Instagram — it has no caption track", async () => {
    global.fetch = vi.fn() as unknown as typeof fetch;
    const out = await fetchNativeCaptionTranscript(
      "https://www.instagram.com/reel/DboX35HAlgT/",
      { allowYtDlp: true },
    );
    expect(out).toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(fetchTikTokCaptionTrackUrlMock).not.toHaveBeenCalled();
  });

  it("does NOT spawn yt-dlp for YouTube when the binary cannot exist (Vercel)", async () => {
    const out = await fetchNativeCaptionTranscript(
      "https://www.youtube.com/shorts/abc123",
      { allowYtDlp: false },
    );
    expect(out).toBeNull();
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it("asks yt-dlp for auto-subs WITHOUT downloading the media (worker)", async () => {
    // The binary "fails" so the function returns null; what is asserted is the
    // argv, because `--skip-download` is the whole saving of this rung.
    execFileMock.mockImplementation(
      (_bin: string, _args: string[], _opts: unknown, cb: (e: Error | null) => void) =>
        cb(new Error("no binary")),
    );
    const out = await fetchNativeCaptionTranscript(
      "https://www.youtube.com/shorts/abc123",
      { allowYtDlp: true },
    );
    expect(out).toBeNull();
    expect(execFileMock).toHaveBeenCalled();
    const args = execFileMock.mock.calls[0][1] as string[];
    expect(args).toContain("--skip-download");
    expect(args).toContain("--write-auto-subs");
    expect(args).toContain("vtt");
  });
});
