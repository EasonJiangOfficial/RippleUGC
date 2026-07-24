// @vitest-environment jsdom
/**
 * VideoPreviewSlideout — the shared, playback-only right-side slide-out used
 * by PopularCreatorCard and TrendingFormatCard tiles. Owner directive
 * (verbatim): "the video should be playable on RippleUGC ... you shouldn't
 * have to go to Instagram or TikTok to watch a video. There shouldn't be a
 * button to do that." Pins: renders the inline player (never a link out),
 * closes on Escape and on backdrop/X click, and stays null when `item` is
 * null.
 */
import { describe, it, expect, vi } from "vitest";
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
};

describe("VideoPreviewSlideout — playable on RippleUGC, never a link out", () => {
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

  it("never renders an external link anywhere in the panel, even in the degraded (playback-failed) state", async () => {
    render(<VideoPreviewSlideout item={ITEM} onClose={() => {}} />);
    const video = await screen.findByTestId("inline-video-player");
    expect(screen.queryByRole("link")).not.toBeInTheDocument();

    fireEvent.error(video);
    expect(
      await screen.findByTestId("inline-video-player-unavailable"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("never renders view/save/comment/like metrics", async () => {
    render(<VideoPreviewSlideout item={ITEM} onClose={() => {}} />);
    await screen.findByTestId("inline-video-player");
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/\bviews\b/i);
    expect(text).not.toMatch(/\bsaves\b/i);
    expect(text).not.toMatch(/\bcomments\b/i);
    expect(text).not.toMatch(/\blikes\b/i);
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
    };
    rerender(<VideoPreviewSlideout item={OTHER} onClose={() => {}} />);
    const second = await screen.findByTestId("inline-video-player");
    expect(second).toHaveAttribute(
      "src",
      expect.stringContaining("/api/inspiration/video/v2/play?source=TRENDING_FORMAT_EXAMPLE"),
    );
  });
});
