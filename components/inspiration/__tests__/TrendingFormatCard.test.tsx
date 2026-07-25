// @vitest-environment jsdom
/**
 * TrendingFormatCard — example-video thumbnails must use the SELF-HEALING
 * /api/thumbnail route (id + type=TRENDING_FORMAT_EXAMPLE), NOT the
 * byte-forwarding /api/proxy/thumbnail that 410s once the stored signed
 * IG/TikTok CDN URL expires. Also pins the onError placeholder fallback and
 * the "no thumbnail → placeholder, no <img>" behaviour.
 */
import { describe, it, expect, vi } from "vitest";
import { render, fireEvent } from "@testing-library/react";
import {
  TrendingFormatCard,
  type TrendingFormatCardData,
} from "@/components/inspiration/TrendingFormatCard";

// framer-motion passthrough (GlassCard). Components are CACHED per tag —
// an uncached Proxy mock returns a new component identity every render,
// remounting the subtree and resetting the `broken` state under test.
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

function makeFormat(
  exampleVideos: TrendingFormatCardData["exampleVideos"],
): TrendingFormatCardData {
  return {
    id: "fmt1",
    name: "Talking head hook",
    description: "Creator opens on a bold claim.",
    currentNicheIds: [],
    experimentalNicheIds: [],
    exampleVideos,
  };
}

const exampleVideo = (
  id: string,
  thumbnailUrl: string | null,
): TrendingFormatCardData["exampleVideos"][number] => ({
  id,
  platform: "INSTAGRAM",
  postUrl: `https://www.instagram.com/p/${id}/`,
  caption: "caption",
  thumbnailUrl,
  viewCount: 1234,
});

describe("TrendingFormatCard example-video thumbnails", () => {
  it("renders the self-healing /api/thumbnail URL with id + TRENDING_FORMAT_EXAMPLE type", () => {
    const { container } = render(
      <TrendingFormatCard
        format={makeFormat([
          exampleVideo("ev1", "https://scontent.cdninstagram.com/v/t.jpg?sig=x"),
        ])}
        nicheNames={{}}
      />,
    );

    const img = container.querySelector("img");
    expect(img).not.toBeNull();
    expect(img!.getAttribute("src")).toBe(
      "/api/thumbnail?id=ev1&type=TRENDING_FORMAT_EXAMPLE",
    );
  });

  it("swaps to the placeholder when the image errors (onError fallback kept)", () => {
    const { container } = render(
      <TrendingFormatCard
        format={makeFormat([
          exampleVideo("ev1", "https://scontent.cdninstagram.com/v/t.jpg?sig=x"),
        ])}
        nicheNames={{}}
      />,
    );

    const img = container.querySelector("img");
    expect(img).not.toBeNull();
    fireEvent.error(img!);
    // Image replaced by the Play-icon placeholder.
    expect(container.querySelector("img")).toBeNull();
  });

  it("swaps to the placeholder when /api/thumbnail serves its terminal 1x1 GIF", () => {
    // Total recovery failure answers HTTP 200 + a transparent 1x1 GIF, so
    // onError never fires — the onLoad pixel check must catch it instead.
    const { container } = render(
      <TrendingFormatCard
        format={makeFormat([
          exampleVideo("ev1", "https://scontent.cdninstagram.com/v/t.jpg?sig=x"),
        ])}
        nicheNames={{}}
      />,
    );

    const img = container.querySelector("img")!;
    Object.defineProperty(img, "naturalWidth", { value: 1, configurable: true });
    Object.defineProperty(img, "naturalHeight", { value: 1, configurable: true });
    fireEvent.load(img);
    expect(container.querySelector("img")).toBeNull();
  });

  it("keeps a successfully-loaded real thumbnail rendered", () => {
    const { container } = render(
      <TrendingFormatCard
        format={makeFormat([
          exampleVideo("ev1", "https://scontent.cdninstagram.com/v/t.jpg?sig=x"),
        ])}
        nicheNames={{}}
      />,
    );

    const img = container.querySelector("img")!;
    Object.defineProperty(img, "naturalWidth", { value: 1080, configurable: true });
    Object.defineProperty(img, "naturalHeight", { value: 1920, configurable: true });
    fireEvent.load(img);
    expect(container.querySelector("img")).not.toBeNull();
  });

  it("renders the placeholder (no <img>) when thumbnailUrl is null", () => {
    const { container } = render(
      <TrendingFormatCard
        format={makeFormat([exampleVideo("ev1", null)])}
        nicheNames={{}}
      />,
    );
    expect(container.querySelector("img")).toBeNull();
  });
});

describe("TrendingFormatCard example videos play on RippleUGC for INSTAGRAM examples (owner: never link out for a platform that can play here)", () => {
  it("opens the on-RippleUGC video preview via onOpenVideo when an example-video tile is clicked, instead of linking out", () => {
    const onOpenVideo = vi.fn();
    const { container } = render(
      <TrendingFormatCard
        format={makeFormat([
          exampleVideo("ev1", "https://scontent.cdninstagram.com/v/t.jpg?sig=x"),
        ])}
        nicheNames={{}}
        onOpenVideo={onOpenVideo}
      />,
    );
    const tile = container.querySelector(
      'button[aria-label^="Play example video with"]',
    );
    expect(tile).toBeTruthy();
    fireEvent.click(tile!);
    expect(onOpenVideo).toHaveBeenCalledTimes(1);
    expect(onOpenVideo).toHaveBeenCalledWith({
      id: "ev1",
      platform: "INSTAGRAM",
      source: "TRENDING_FORMAT_EXAMPLE",
      thumbnailUrl: "https://scontent.cdninstagram.com/v/t.jpg?sig=x",
      title: "caption",
      subtitle: "Example — Talking head hook",
      postUrl: "https://www.instagram.com/p/ev1/",
    });
  });

  it("renders the example-video tile as a <button>, never an <a>, for INSTAGRAM examples — TIKTOK/YOUTUBE fixtures restore the <a> instead (see the P0 describe below)", () => {
    const { container } = render(
      <TrendingFormatCard
        format={makeFormat([
          exampleVideo("ev1", "https://scontent.cdninstagram.com/v/t.jpg?sig=x"),
          exampleVideo("ev2", "https://scontent.cdninstagram.com/v/t2.jpg?sig=y"),
        ])}
        nicheNames={{}}
        onOpenVideo={vi.fn()}
      />,
    );
    // No <a> tags on this card for these INSTAGRAM fixtures — unlike
    // PopularCreatorCard, there is no profile link here at all. (A TIKTOK/
    // YOUTUBE fixture DOES render an <a> — see the P0 describe below.)
    expect(container.querySelectorAll("a")).toHaveLength(0);
    const tileButtons = container.querySelectorAll(
      'button[aria-label^="Play example video with"]',
    );
    expect(tileButtons.length).toBe(2);
    for (const btn of Array.from(tileButtons)) {
      expect(btn.tagName).toBe("BUTTON");
      expect(btn.getAttribute("href")).toBeNull();
    }
  });

  it("still renders (no crash) and does not throw when onOpenVideo is omitted — a tile click is then a no-op", () => {
    const { container } = render(
      <TrendingFormatCard
        format={makeFormat([
          exampleVideo("ev1", "https://scontent.cdninstagram.com/v/t.jpg?sig=x"),
        ])}
        nicheNames={{}}
      />,
    );
    const tile = container.querySelector(
      'button[aria-label^="Play example video with"]',
    );
    expect(tile).toBeTruthy();
    expect(() => fireEvent.click(tile!)).not.toThrow();
  });
});

describe("TrendingFormatCard P0: TikTok now plays inline like Instagram; only YouTube still links out", () => {
  // TikTok inspiration videos are now downloaded on first play and mirrored
  // to our own storage (lib/inspiration/video-mirror.ts) rather than linked
  // out — see InlineVideoPlayer.tsx's module doc + `canPlayInline`. YouTube
  // still has no playable-media resolution path anywhere in this codebase
  // (no YouTube scraper at all, and the single-post recovery fallback only
  // supports INSTAGRAM), so that tile alone keeps the original external link
  // — routing it into the on-RippleUGC slide-out would open a panel that can
  // never play anything.
  const exampleVideoOf = (
    id: string,
    platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE",
    postUrl: string,
  ): TrendingFormatCardData["exampleVideos"][number] => ({
    id,
    platform,
    postUrl,
    caption: "caption",
    thumbnailUrl: null,
    viewCount: 1234,
  });

  it("renders an INSTAGRAM example tile as a <button> that opens the slide-out", () => {
    const onOpenVideo = vi.fn();
    const { container } = render(
      <TrendingFormatCard
        format={makeFormat([
          exampleVideoOf("ev1", "INSTAGRAM", "https://www.instagram.com/reel/ev1/"),
        ])}
        nicheNames={{}}
        onOpenVideo={onOpenVideo}
      />,
    );
    const tile = container.querySelector(
      '[aria-label^="Play example video with"]',
    );
    expect(tile).toBeTruthy();
    expect(tile!.tagName).toBe("BUTTON");
    fireEvent.click(tile!);
    expect(onOpenVideo).toHaveBeenCalledTimes(1);
  });

  it("renders a TIKTOK example tile as a <button> that opens the slide-out — never an external <a> anymore", () => {
    const onOpenVideo = vi.fn();
    const { container } = render(
      <TrendingFormatCard
        format={makeFormat([
          exampleVideoOf(
            "ev1",
            "TIKTOK",
            "https://www.tiktok.com/@creator/video/123",
          ),
        ])}
        nicheNames={{}}
        onOpenVideo={onOpenVideo}
      />,
    );
    const tile = container.querySelector(
      '[aria-label^="Play example video with"]',
    );
    expect(tile).toBeTruthy();
    expect(tile!.tagName).toBe("BUTTON");
    fireEvent.click(tile!);
    expect(onOpenVideo).toHaveBeenCalledTimes(1);
    expect(onOpenVideo).toHaveBeenCalledWith({
      id: "ev1",
      platform: "TIKTOK",
      source: "TRENDING_FORMAT_EXAMPLE",
      thumbnailUrl: null,
      title: "caption",
      subtitle: "Example — Talking head hook",
      postUrl: "https://www.tiktok.com/@creator/video/123",
    });
    // No "Open example video with" external-link tile exists for TikTok
    // anymore.
    expect(
      container.querySelector('a[aria-label^="Open example video with"]'),
    ).toBeNull();
  });

  it("renders a YOUTUBE example tile as an <a> to postUrl and opens NO slide-out", () => {
    const onOpenVideo = vi.fn();
    const { container } = render(
      <TrendingFormatCard
        format={makeFormat([
          exampleVideoOf(
            "ev1",
            "YOUTUBE",
            "https://www.youtube.com/shorts/abc123",
          ),
        ])}
        nicheNames={{}}
        onOpenVideo={onOpenVideo}
      />,
    );
    const tile = container.querySelector(
      '[aria-label^="Open example video with"]',
    );
    expect(tile).toBeTruthy();
    expect(tile!.tagName).toBe("A");
    expect(tile!.getAttribute("href")).toBe(
      "https://www.youtube.com/shorts/abc123",
    );
    fireEvent.click(tile!);
    expect(onOpenVideo).not.toHaveBeenCalled();
    expect(
      container.querySelector('button[aria-label^="Play example video with"]'),
    ).toBeNull();
  });
});
