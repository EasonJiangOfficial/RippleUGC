// @vitest-environment jsdom
/**
 * PopularCreatorsSection — wires PopularCreatorCard's top-video tiles to the
 * on-RippleUGC video preview slide-out. Owner directive (verbatim): "the
 * video should be playable on RippleUGC ... you shouldn't have to go to
 * Instagram or TikTok to watch a video. There shouldn't be a button to do
 * that." Pins: clicking a tile opens VideoPreviewSlideout with the inline
 * player, scoped to the clicked video; no link out anywhere.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

// Cached per-tag passthrough — GlassCard/SlideoutPanel use framer-motion, and
// an uncached Proxy mock would hand out a new component identity every
// render, remounting the subtree under test.
vi.mock("framer-motion", () => {
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const {
            initial: _i,
            animate: _a,
            exit: _e,
            transition: _t,
            whileTap: _wt,
            whileHover: _wh,
            ...rest
          } = props;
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

// CopyLinkButton (rendered inside PopularCreatorCard's video tiles) calls
// useToast(), which throws outside a ToastProvider.
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));

import { PopularCreatorsSection } from "@/components/inspiration/PopularCreatorsSection";
import type { PopularCreatorCardData } from "@/components/inspiration/PopularCreatorCard";

function makeCreator(id: string): PopularCreatorCardData {
  return {
    id,
    platform: "INSTAGRAM",
    username: `creator-${id}`,
    displayName: `Creator ${id}`,
    profilePicUrl: null,
    followerCount: 1000,
    videoCount: 1,
    recencyFallback: false,
    topVideos: [
      {
        id: `${id}-v1`,
        thumbnailUrl: null,
        postUrl: `https://www.instagram.com/p/${id}/`,
        viewCount: 100,
        likeCount: 10,
      },
    ],
  };
}

function mockFetch(creators: PopularCreatorCardData[]) {
  return vi.fn(async (url: string) => {
    if (url.startsWith("/api/inspiration/popular-creators")) {
      return { ok: true, json: async () => ({ creators }) } as Response;
    }
    // InlineVideoPlayer's probe route (see InlineVideoPlayer.tsx's module
    // doc) — resolve straight to "playable" so a clicked tile's player
    // reaches its working <video> state, exactly like the old
    // synchronous-mount player did.
    if (url.startsWith("/api/inspiration/video/") && url.includes("probe=1")) {
      return {
        ok: true,
        json: async () => ({ state: "playable", reason: "mirror" }),
      } as Response;
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
}

const defaultProps = {
  selectedNiche: null as string | null,
  selectedNicheName: null as string | null,
};

beforeEach(() => {
  vi.stubGlobal("fetch", mockFetch([]));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("PopularCreatorsSection · tile click opens the on-RippleUGC preview (owner: never link out)", () => {
  it("clicking a top-video tile opens the preview slide-out with an inline player scoped to that video", async () => {
    vi.stubGlobal("fetch", mockFetch([makeCreator("c1")]));
    render(<PopularCreatorsSection {...defaultProps} />);

    await screen.findByText("Creator c1");
    expect(screen.queryByTestId("inline-video-player")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /play video with/i }));

    const video = await screen.findByTestId("inline-video-player");
    expect(video).toHaveAttribute(
      "src",
      expect.stringContaining(
        "/api/inspiration/video/c1-v1/play?source=PUBLIC_CREATOR_VIDEO",
      ),
    );
  });

  it("never renders an external link from a video tile — only the creator-profile link remains an <a>", async () => {
    vi.stubGlobal("fetch", mockFetch([makeCreator("c1")]));
    const { container } = render(<PopularCreatorsSection {...defaultProps} />);

    await screen.findByText("Creator c1");
    const anchors = Array.from(container.querySelectorAll("a"));
    expect(anchors).toHaveLength(1);
    // Trailing slash: the card builds this href via the shared
    // getPlatformProfileUrl (lib/platform-display.ts) — see
    // PopularCreatorCard.test.tsx for that switch's dedicated coverage.
    expect(anchors[0].getAttribute("href")).toBe(
      "https://www.instagram.com/creator-c1/",
    );
  });

  it("closes the preview when the panel's close button is clicked", async () => {
    vi.stubGlobal("fetch", mockFetch([makeCreator("c1")]));
    render(<PopularCreatorsSection {...defaultProps} />);

    await screen.findByText("Creator c1");
    fireEvent.click(screen.getByRole("button", { name: /play video with/i }));
    await screen.findByTestId("inline-video-player");

    const closeBtn = document
      .querySelector("button svg.lucide-x")
      ?.closest("button");
    expect(closeBtn).toBeTruthy();
    fireEvent.click(closeBtn!);
    expect(screen.queryByTestId("inline-video-player")).toBeNull();
  });
});

/**
 * Owner pass, 2026-08 (verbatim, over the Popular creators screenshot): "same
 * with this remove the mini text and the counter of creators".
 */
describe("PopularCreatorsSection · simplified header (owner: remove the mini text and the creator counter)", () => {
  it("renders no 'Curated picks' eyebrow", async () => {
    vi.stubGlobal("fetch", mockFetch([makeCreator("c1")]));
    render(<PopularCreatorsSection {...defaultProps} />);
    await screen.findByText("Creator c1");
    expect(screen.queryByText(/curated picks/i)).toBeNull();
  });

  it("renders no 'N creators' counter pill", async () => {
    vi.stubGlobal("fetch", mockFetch([makeCreator("c1"), makeCreator("c2")]));
    render(<PopularCreatorsSection {...defaultProps} />);
    await screen.findByText("Creator c1");
    expect(screen.queryByText(/^\d+ creators$/)).toBeNull();
  });

  /**
   * ⛔ 2026-08-31: HE DID ASK, and this assertion is inverted rather than
   * deleted. The owner sent one screenshot per section captioned *"remove
   * this subtext"* / *"same with this"*. The title stays and now carries the
   * section on its own; the sentence must not grow back.
   */
  it("renders the title, and NOT the supporting line under it", async () => {
    vi.stubGlobal("fetch", mockFetch([makeCreator("c1")]));
    const { container } = render(<PopularCreatorsSection {...defaultProps} />);
    await screen.findByText("Creator c1");
    expect(container.textContent).toContain("Popular");
    expect(container.textContent).not.toContain(
      "Hand-picked accounts worth studying",
    );
  });
});
