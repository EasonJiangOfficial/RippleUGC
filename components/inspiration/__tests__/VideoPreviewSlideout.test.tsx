// @vitest-environment jsdom
/**
 * VideoPreviewSlideout — the shared right-side slide-out used by
 * PopularCreatorCard and TrendingFormatCard tiles. Owner directive
 * (verbatim): "the video should be playable on RippleUGC ... you shouldn't
 * have to go to Instagram or TikTok to watch a video. There shouldn't be a
 * button to do that." Pins: renders the inline player with NO link alongside
 * a working player, closes on Escape and on backdrop/X click, and stays null
 * when `item` is null.
 *
 * Also pins the owner's follow-up ruling: a playback FAILURE must not be a
 * dead end — the degraded state offers an "Open on <Platform>" fallback
 * built from `item.postUrl`, ONLY in the failed state (never alongside a
 * working player). INSTAGRAM and TIKTOK both reach this slide-out and play
 * inline (TikTok's video is lazily mirrored to our own storage on first
 * play — see InlineVideoPlayer.tsx's module doc); only YOUTUBE still has no
 * playable-media path and links out instead of opening this panel. Whether
 * Retry is offered is driven by the server's probe response
 * (`isPermanentlyUnsupported` in InlineVideoPlayer.tsx), not by a hardcoded
 * platform list: a TikTok mirror failure is retryable (this file pins the
 * honest "couldn't be downloaded" copy + Retry + fallback link for that
 * case), while a genuinely-unsupported platform (YOUTUBE today) withholds
 * Retry but still offers the fallback link.
 *
 * This slide-out is NOT playback-only anymore — VideoInsightsPanel fills the
 * space beside the video with performance/trending/post-detail/transcript
 * metrics (owner: "where are the metrics on the side I wanted you to add to
 * the slideout?"). Its own render logic is covered by
 * VideoInsightsPanel.test.tsx; `fetch` is stubbed here purely so mounting it
 * as part of this slide-out doesn't make a real network call.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import {
  VideoPreviewSlideout,
  type VideoPreviewItem,
} from "@/components/inspiration/VideoPreviewSlideout";

// framer-motion passthrough (SlideoutPanel). Cached per tag — an uncached
// Proxy mock returns a new component identity every render, which would
// remount the subtree and reset InlineVideoPlayer's internal state under
// test.
vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, whileHover, ...rest } = props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

const ITEM: VideoPreviewItem = {
  id: "v1",
  platform: "INSTAGRAM",
  source: "PUBLIC_CREATOR_VIDEO",
  thumbnailUrl: "https://scontent.cdninstagram.com/v/t.jpg?sig=a",
  title: null,
  subtitle: "@creator",
  postUrl: "https://www.instagram.com/p/v1/",
};

function probeResponse(body: { state: string; reason?: string }) {
  return { ok: true, status: 200, json: async () => body } as Response;
}

let fetchMock: ReturnType<typeof vi.fn>;

// InlineVideoPlayer now probes `?probe=1` on mount before it ever renders a
// <video> (see InlineVideoPlayer.tsx's module doc) — every test here must
// stub that probe rather than let the real player hang in "probing" or hit
// the network. Default: resolve straight to "playable" so most tests reach
// the working <video>, exactly like the old synchronous-mount player did;
// individual tests override this to exercise a degraded state instead.
// ONE stub serving both consumers this panel now mounts, routed by URL:
//   - InlineVideoPlayer's `?probe=1` → "playable", so most tests reach the
//     working <video> (individual tests override to exercise a degraded state);
//   - VideoInsightsPanel's insights fetch → 500, so it renders its own
//     ErrorRetry state and this file's player/shell assertions stay unaffected
//     by insights content. Panel content itself is covered by
//     VideoInsightsPanel.test.tsx; the point here is only that mounting it
//     never makes a real network call.
// Per-test overrides set these rather than replacing `fetchMock` wholesale:
// this panel now issues TWO different fetches (the player's probe and the
// insights payload), so a blanket `mockResolvedValue` would hand a
// probe-shaped body to VideoInsightsPanel and blow it up.
let probeBody: { state: string; reason?: string };
let insightsBody: unknown | null;

beforeEach(() => {
  probeBody = { state: "playable", reason: "mirror" };
  insightsBody = null; // null ⇒ 500 ⇒ the panel's own ErrorRetry state
  fetchMock = vi.fn(async (input: unknown) => {
    if (String(input).includes("/insights")) {
      return insightsBody === null
        ? new Response(JSON.stringify({ error: "not mocked" }), { status: 500 })
        : new Response(JSON.stringify(insightsBody), { status: 200 });
    }
    return probeResponse(probeBody);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("VideoPreviewSlideout — playable on RippleUGC, no link on the working path", () => {
  it("renders nothing when item is null", () => {
    render(<VideoPreviewSlideout item={null} onClose={() => {}} />);
    expect(screen.queryByTestId("inline-video-player")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Preview" })).not.toBeInTheDocument();
  });

  it("renders the inline player pointed at the resolve+redirect route, scoped by id and source", async () => {
    render(<VideoPreviewSlideout item={ITEM} onClose={() => {}} />);
    const video = await screen.findByTestId("inline-video-player");
    expect(video.tagName).toBe("VIDEO");
    expect(video).toHaveAttribute(
      "src",
      expect.stringContaining(
        `/api/inspiration/video/${ITEM.id}/play?source=PUBLIC_CREATOR_VIDEO`,
      ),
    );
    expect(video).toHaveAttribute(
      "poster",
      "/api/thumbnail?id=v1&type=PUBLIC_CREATOR_VIDEO",
    );
    expect(video).toHaveAttribute("controls");
  });

  it("titles the panel 'Preview'", async () => {
    render(<VideoPreviewSlideout item={ITEM} onClose={() => {}} />);
    expect(
      await screen.findByRole("heading", { name: "Preview" }),
    ).toBeInTheDocument();
  });

  it("renders the optional title/subtitle lines when present", async () => {
    render(
      <VideoPreviewSlideout
        item={{ ...ITEM, title: "A caption", subtitle: "Example — Hook" }}
        onClose={() => {}}
      />,
    );
    expect(await screen.findByText("A caption")).toBeInTheDocument();
    expect(await screen.findByText("Example — Hook")).toBeInTheDocument();
  });

  it("renders no link while the player is actually working (success state)", async () => {
    render(<VideoPreviewSlideout item={ITEM} onClose={() => {}} />);
    await screen.findByTestId("inline-video-player");
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("offers an 'Open on Instagram' fallback link in the degraded (playback-failed) state for an INSTAGRAM item", async () => {
    render(<VideoPreviewSlideout item={ITEM} onClose={() => {}} />);
    const video = await screen.findByTestId("inline-video-player");
    fireEvent.error(video);
    await screen.findByTestId("inline-video-player-unavailable");

    const link = await screen.findByRole("link", { name: /open on instagram/i });
    expect(link).toHaveAttribute("href", ITEM.postUrl);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("a failed TikTok mirror shows the honest 'couldn't be downloaded' message, DOES offer Retry, and still offers a working 'Open on TikTok' fallback link — TikTok is retryable, not permanently unsupported", async () => {
    const tiktokItem: VideoPreviewItem = {
      ...ITEM,
      platform: "TIKTOK",
      postUrl: "https://www.tiktok.com/@creator/video/1",
    };
    probeBody = { state: "unavailable", reason: "tiktok-mirror-failed" };
    render(<VideoPreviewSlideout item={tiktokItem} onClose={() => {}} />);
    const unavailable = await screen.findByTestId("inline-video-player-unavailable");
    expect(unavailable).toHaveTextContent(
      "This TikTok couldn't be downloaded right now. It may be temporary — try again in a bit.",
    );

    // Retryable — a fresh mirror attempt might succeed even after a prior
    // failure; TikTok stopped being permanently unsupported once mirroring
    // shipped.
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
    const link = await screen.findByRole("link", { name: /open on tiktok/i });
    expect(link).toHaveAttribute("href", tiktokItem.postUrl);
  });

  it("a genuinely-unsupported platform (YouTube) still renders NO Retry button, only the fallback link", async () => {
    const youtubeItem: VideoPreviewItem = {
      ...ITEM,
      platform: "YOUTUBE",
      postUrl: "https://www.youtube.com/watch?v=1",
    };
    probeBody = { state: "unsupported", reason: "no-playable-media-for-YOUTUBE" };
    render(<VideoPreviewSlideout item={youtubeItem} onClose={() => {}} />);
    await screen.findByTestId("inline-video-player-unavailable");

    expect(screen.queryByRole("button", { name: /retry/i })).not.toBeInTheDocument();
    const link = await screen.findByRole("link", { name: /open on youtube/i });
    expect(link).toHaveAttribute("href", youtubeItem.postUrl);
  });

  it("never overlays metrics on the video frame itself — they render in VideoInsightsPanel beside it instead", async () => {
    insightsBody = {
      viewCount: 42000,
      likeCount: 1200,
      commentCount: 34,
      viewsPerHour: 900,
      engagementRate: 0.03,
      rank: null,
      caption: null,
      hashtags: [],
      postedAt: null,
      creatorHandle: null,
      followerCount: null,
      transcript: null,
    };
    render(<VideoPreviewSlideout item={ITEM} onClose={() => {}} />);
    const video = await screen.findByTestId("inline-video-player");
    // The player's own frame (its immediate parent — see the wrapper div in
    // VideoPreviewSlideout.tsx) carries no overlay text of any kind.
    expect(video.parentElement?.textContent ?? "").toBe("");
    // The metrics DO exist — just in the insights panel beside the player,
    // proving the owner's ask ("where are the metrics on the side...") is
    // actually honored rather than the old playback-only behavior silently
    // persisting.
    await screen.findByTestId("insights-section-performance");
    expect(screen.getByText("42.0K")).toBeInTheDocument();
  });

  it("calls onClose when the panel's close (X) button is clicked", async () => {
    const onClose = vi.fn();
    render(<VideoPreviewSlideout item={ITEM} onClose={onClose} />);
    await screen.findByTestId("inline-video-player");
    const closeBtn = document.querySelector(
      'button svg.lucide-x',
    )?.closest("button");
    expect(closeBtn).toBeTruthy();
    fireEvent.click(closeBtn!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("calls onClose on Escape", async () => {
    const onClose = vi.fn();
    render(<VideoPreviewSlideout item={ITEM} onClose={onClose} />);
    await screen.findByTestId("inline-video-player");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("switches to a newly-selected video's player when item changes (keyed remount resets error/retry state)", async () => {
    const { rerender } = render(
      <VideoPreviewSlideout item={ITEM} onClose={() => {}} />,
    );
    const first = await screen.findByTestId("inline-video-player");
    expect(first).toHaveAttribute(
      "src",
      expect.stringContaining("/api/inspiration/video/v1/play?source=PUBLIC_CREATOR_VIDEO"),
    );

    const OTHER: VideoPreviewItem = {
      id: "v2",
      platform: "TIKTOK",
      source: "TRENDING_FORMAT_EXAMPLE",
      thumbnailUrl: null,
      title: "caption 2",
      subtitle: "Example — Other format",
      postUrl: "https://www.tiktok.com/@creator/video/2",
    };
    rerender(<VideoPreviewSlideout item={OTHER} onClose={() => {}} />);
    const second = await screen.findByTestId("inline-video-player");
    expect(second).toHaveAttribute(
      "src",
      expect.stringContaining("/api/inspiration/video/v2/play?source=TRENDING_FORMAT_EXAMPLE"),
    );
  });
});
