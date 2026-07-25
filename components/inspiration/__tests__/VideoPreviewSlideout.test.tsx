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
 * working player). In production only INSTAGRAM items ever reach this
 * slide-out (TIKTOK/YOUTUBE tiles link out directly instead of opening it —
 * see above), but InlineVideoPlayer's fallback is not INSTAGRAM-specific: it
 * renders for ANY platform whose failure is permanent, which today is every
 * platform except INSTAGRAM (see InlineVideoPlayer.tsx's module doc) — this
 * file pins that a non-INSTAGRAM item would still degrade sanely (no Retry,
 * a working "Open on <Platform>" link) if one ever did reach here.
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

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  // Default: insights fetch "fails" (VideoInsightsPanel shows its own
  // ErrorRetry state) — keeps this file's assertions about the player/panel
  // shell unaffected by insights content unless a test opts into real data.
  fetchMock = vi.fn(
    async () =>
      new Response(JSON.stringify({ error: "not mocked" }), { status: 500 }),
  );
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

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

  it("renders NO Retry but a working 'Open on TikTok' fallback link in the degraded state for a non-INSTAGRAM item — TikTok's failure here is permanent, not transient", async () => {
    const tiktokItem: VideoPreviewItem = {
      ...ITEM,
      platform: "TIKTOK",
      postUrl: "https://www.tiktok.com/@creator/video/1",
    };
    render(<VideoPreviewSlideout item={tiktokItem} onClose={() => {}} />);
    const video = await screen.findByTestId("inline-video-player");
    fireEvent.error(video);
    await screen.findByTestId("inline-video-player-unavailable");

    expect(screen.queryByRole("button", { name: /retry/i })).not.toBeInTheDocument();
    const link = await screen.findByRole("link", { name: /open on tiktok/i });
    expect(link).toHaveAttribute("href", tiktokItem.postUrl);
  });

  it("never overlays metrics on the video frame itself — they render in VideoInsightsPanel beside it instead", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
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
        }),
        { status: 200 },
      ),
    );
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
