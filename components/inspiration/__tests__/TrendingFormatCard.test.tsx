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
