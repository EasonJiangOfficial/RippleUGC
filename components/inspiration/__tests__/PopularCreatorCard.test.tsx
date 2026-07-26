// @vitest-environment jsdom
/**
 * PopularCreatorCard — top-video thumbnails are PublicCreatorVideo rows and
 * must use the SELF-HEALING /api/thumbnail route (id +
 * type=PUBLIC_CREATOR_VIDEO). The creator PROFILE pic stays on the
 * byte-forwarding proxy (no self-healing row type for PublicCreator).
 */
import { describe, it, expect, vi } from "vitest";
import { render, fireEvent } from "@testing-library/react";
import {
  PopularCreatorCard,
  type PopularCreatorCardData,
} from "@/components/inspiration/PopularCreatorCard";

// framer-motion passthrough (GlassCard). Cached per tag — see the memory
// note: an uncached Proxy mock remounts the subtree every render.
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

// CopyLinkButton calls useToast(), which throws outside a ToastProvider.
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));

const PROFILE_PIC = "https://scontent.cdninstagram.com/v/pic.jpg?sig=p";

function makeCreator(
  over: Partial<PopularCreatorCardData> = {},
): PopularCreatorCardData {
  return {
    id: "c1",
    platform: "INSTAGRAM",
    username: "creator",
    displayName: "Creator",
    profilePicUrl: PROFILE_PIC,
    followerCount: 10_000,
    videoCount: 3,
    recencyFallback: false,
    topVideos: [
      {
        id: "v1",
        thumbnailUrl: "https://scontent.cdninstagram.com/v/t1.jpg?sig=a",
        postUrl: "https://www.instagram.com/p/v1/",
        viewCount: 500,
        likeCount: 50,
      },
      {
        id: "v2",
        thumbnailUrl: "https://scontent.cdninstagram.com/v/t2.jpg?sig=b",
        postUrl: "https://www.instagram.com/p/v2/",
        viewCount: 400,
        likeCount: 40,
      },
    ],
    ...over,
  };
}

describe("PopularCreatorCard thumbnails", () => {
  it("renders top-video thumbs via the self-healing /api/thumbnail route", () => {
    const { container } = render(
      <PopularCreatorCard creator={makeCreator()} />,
    );
    const srcs = Array.from(container.querySelectorAll("img")).map((i) =>
      i.getAttribute("src"),
    );
    expect(srcs).toContain("/api/thumbnail?id=v1&type=PUBLIC_CREATOR_VIDEO");
    expect(srcs).toContain("/api/thumbnail?id=v2&type=PUBLIC_CREATOR_VIDEO");
  });

  it("keeps the profile pic on the byte-forwarding proxy", () => {
    const { container } = render(
      <PopularCreatorCard creator={makeCreator()} />,
    );
    const srcs = Array.from(container.querySelectorAll("img")).map((i) =>
      i.getAttribute("src"),
    );
    expect(srcs).toContain(
      `/api/proxy/thumbnail?url=${encodeURIComponent(PROFILE_PIC)}`,
    );
  });

  it("swaps a video thumb to the placeholder when /api/thumbnail serves its terminal 1x1 GIF", () => {
    // Total recovery failure answers HTTP 200 + a transparent 1x1 GIF, so
    // onError never fires — the onLoad pixel check must catch it instead.
    const { container } = render(
      <PopularCreatorCard creator={makeCreator()} />,
    );
    const img = Array.from(container.querySelectorAll("img")).find((i) =>
      i.getAttribute("src")?.startsWith("/api/thumbnail?id=v1"),
    )!;
    Object.defineProperty(img, "naturalWidth", { value: 1, configurable: true });
    Object.defineProperty(img, "naturalHeight", { value: 1, configurable: true });
    fireEvent.load(img);
    const srcs = Array.from(container.querySelectorAll("img")).map((i) =>
      i.getAttribute("src"),
    );
    expect(srcs).not.toContain("/api/thumbnail?id=v1&type=PUBLIC_CREATOR_VIDEO");
    expect(srcs).toContain("/api/thumbnail?id=v2&type=PUBLIC_CREATOR_VIDEO");
  });

  it("swaps a broken video thumb to the placeholder without touching its siblings", () => {
    const { container } = render(
      <PopularCreatorCard creator={makeCreator()} />,
    );
    const v1 = Array.from(container.querySelectorAll("img")).find(
      (i) => i.getAttribute("src") === "/api/thumbnail?id=v1&type=PUBLIC_CREATOR_VIDEO",
    );
    expect(v1).toBeDefined();
    fireEvent.error(v1!);

    const srcsAfter = Array.from(container.querySelectorAll("img")).map((i) =>
      i.getAttribute("src"),
    );
    expect(srcsAfter).not.toContain(
      "/api/thumbnail?id=v1&type=PUBLIC_CREATOR_VIDEO",
    );
    // Sibling video thumb + profile pic survive.
    expect(srcsAfter).toContain(
      "/api/thumbnail?id=v2&type=PUBLIC_CREATOR_VIDEO",
    );
    expect(srcsAfter).toContain(
      `/api/proxy/thumbnail?url=${encodeURIComponent(PROFILE_PIC)}`,
    );
  });

  it("renders the placeholder (no video <img>) when a top video has no thumbnail", () => {
    const creator = makeCreator({
      topVideos: [
        {
          id: "v1",
          thumbnailUrl: null,
          postUrl: "https://www.instagram.com/p/v1/",
          viewCount: 500,
          likeCount: 50,
        },
      ],
    });
    const { container } = render(<PopularCreatorCard creator={creator} />);
    const srcs = Array.from(container.querySelectorAll("img")).map((i) =>
      i.getAttribute("src"),
    );
    expect(srcs.some((s) => s?.startsWith("/api/thumbnail"))).toBe(false);
  });
});

describe("PopularCreatorCard video tiles play on RippleUGC for INSTAGRAM creators (owner: never link out for a platform that can play here)", () => {
  it("opens the on-RippleUGC video preview via onOpenVideo when a top-video tile is clicked, instead of linking out", () => {
    const onOpenVideo = vi.fn();
    const creator = makeCreator();
    const { container } = render(
      <PopularCreatorCard creator={creator} onOpenVideo={onOpenVideo} />,
    );
    const tile = container.querySelector(
      'button[aria-label^="Play video with"]',
    );
    expect(tile).toBeTruthy();
    fireEvent.click(tile!);
    expect(onOpenVideo).toHaveBeenCalledTimes(1);
    expect(onOpenVideo).toHaveBeenCalledWith({
      id: "v1",
      platform: "INSTAGRAM",
      source: "PUBLIC_CREATOR_VIDEO",
      thumbnailUrl: "https://scontent.cdninstagram.com/v/t1.jpg?sig=a",
      title: null,
      subtitle: "@creator",
      postUrl: "https://www.instagram.com/p/v1/",
    });
  });

  it("renders the video tile as a <button>, not an <a>, for an INSTAGRAM creator — TIKTOK/YOUTUBE fixtures restore the <a> instead (see the P0 describe below)", () => {
    const { container } = render(
      <PopularCreatorCard creator={makeCreator()} onOpenVideo={vi.fn()} />,
    );
    // The card's only anchor is the creator-profile link at the top of the
    // card — the video tiles must have zero <a> tags among them.
    const anchors = Array.from(container.querySelectorAll("a"));
    expect(anchors).toHaveLength(1);
    // Trailing slash: the card now builds this href via the shared
    // getPlatformProfileUrl (lib/platform-display.ts) instead of a private
    // per-component helper, so every IG profile link — real or placeholder —
    // agrees with the rest of the app on the canonical Instagram profile URL
    // shape (see that function's own test suite).
    expect(anchors[0].getAttribute("href")).toBe(
      "https://www.instagram.com/creator/",
    );
    // Every top-video tile is a <button>, and none carry an href/target to
    // Instagram/TikTok's postUrl.
    const tileButtons = container.querySelectorAll(
      'button[aria-label^="Play video with"]',
    );
    expect(tileButtons.length).toBe(2);
    for (const btn of Array.from(tileButtons)) {
      expect(btn.tagName).toBe("BUTTON");
      expect(btn.getAttribute("href")).toBeNull();
    }
  });

  it("still renders (no crash) and does not throw when onOpenVideo is omitted — a tile click is then a no-op", () => {
    const { container } = render(<PopularCreatorCard creator={makeCreator()} />);
    const tile = container.querySelector(
      'button[aria-label^="Play video with"]',
    );
    expect(tile).toBeTruthy();
    expect(() => fireEvent.click(tile!)).not.toThrow();
  });
});

describe("PopularCreatorCard P0: TikTok now plays inline like Instagram; only YouTube still links out", () => {
  // TikTok inspiration videos are now downloaded on first play and mirrored
  // to our own storage (lib/inspiration/video-mirror.ts) rather than linked
  // out — see InlineVideoPlayer.tsx's module doc + `canPlayInline`. YouTube
  // still has no playable-media resolution path anywhere in this codebase
  // (no per-account YouTube scraper, and the single-post recovery fallback
  // in lib/inspiration/transcript-recovery.ts only supports INSTAGRAM), so
  // routing a YOUTUBE tile into the on-RippleUGC slide-out would still open a
  // panel that can never play anything — that tile alone keeps the original
  // external link.
  it("renders an INSTAGRAM tile as a <button> that opens the slide-out", () => {
    const onOpenVideo = vi.fn();
    const { container } = render(
      <PopularCreatorCard
        creator={makeCreator({ platform: "INSTAGRAM" })}
        onOpenVideo={onOpenVideo}
      />,
    );
    const tile = container.querySelector('[aria-label^="Play video with"]');
    expect(tile).toBeTruthy();
    expect(tile!.tagName).toBe("BUTTON");
    fireEvent.click(tile!);
    expect(onOpenVideo).toHaveBeenCalledTimes(1);
  });

  it("renders a TIKTOK tile as a <button> that opens the slide-out — never an external <a> anymore", () => {
    const onOpenVideo = vi.fn();
    const creator = makeCreator({
      platform: "TIKTOK",
      topVideos: [
        {
          id: "v1",
          thumbnailUrl: "https://p16-sign.tiktokcdn.com/t1.jpg?sig=a",
          postUrl: "https://www.tiktok.com/@creator/video/123",
          viewCount: 500,
          likeCount: 50,
        },
      ],
    });
    const { container } = render(
      <PopularCreatorCard creator={creator} onOpenVideo={onOpenVideo} />,
    );
    const tile = container.querySelector('[aria-label^="Play video with"]');
    expect(tile).toBeTruthy();
    expect(tile!.tagName).toBe("BUTTON");
    fireEvent.click(tile!);
    expect(onOpenVideo).toHaveBeenCalledTimes(1);
    expect(onOpenVideo).toHaveBeenCalledWith({
      id: "v1",
      platform: "TIKTOK",
      source: "PUBLIC_CREATOR_VIDEO",
      thumbnailUrl: "https://p16-sign.tiktokcdn.com/t1.jpg?sig=a",
      title: null,
      subtitle: "@creator",
      postUrl: "https://www.tiktok.com/@creator/video/123",
    });
    // No "Open video with" external-link tile exists for TikTok anymore.
    expect(
      container.querySelector('a[aria-label^="Open video with"]'),
    ).toBeNull();
  });

  it("renders a YOUTUBE tile as an <a> to postUrl and opens NO slide-out", () => {
    const onOpenVideo = vi.fn();
    const creator = makeCreator({
      platform: "YOUTUBE",
      topVideos: [
        {
          id: "v1",
          thumbnailUrl: "https://i.ytimg.com/vi/abc/default.jpg",
          postUrl: "https://www.youtube.com/shorts/abc123",
          viewCount: 500,
          likeCount: 50,
        },
      ],
    });
    const { container } = render(
      <PopularCreatorCard creator={creator} onOpenVideo={onOpenVideo} />,
    );
    const tile = container.querySelector('[aria-label^="Open video with"]');
    expect(tile).toBeTruthy();
    expect(tile!.tagName).toBe("A");
    expect(tile!.getAttribute("href")).toBe(
      "https://www.youtube.com/shorts/abc123",
    );
    fireEvent.click(tile!);
    expect(onOpenVideo).not.toHaveBeenCalled();
    expect(
      container.querySelector('button[aria-label^="Play video with"]'),
    ).toBeNull();
  });

  it("keeps the CopyLinkButton overlay working as a sibling of a TIKTOK <button> tile (no invalid button-in-button nesting)", () => {
    const creator = makeCreator({
      platform: "TIKTOK",
      topVideos: [
        {
          id: "v1",
          thumbnailUrl: null,
          postUrl: "https://www.tiktok.com/@creator/video/123",
          viewCount: 500,
          likeCount: 50,
        },
      ],
    });
    const { container } = render(<PopularCreatorCard creator={creator} onOpenVideo={vi.fn()} />);
    const copyButton = container.querySelector('button[aria-label="Copy TikTok link"]');
    expect(copyButton).toBeTruthy();
    const tileButton = container.querySelector('button[aria-label^="Play video with"]');
    expect(tileButton).toBeTruthy();
    // The copy button is NOT a descendant of the tile button (sibling overlay).
    expect(tileButton!.contains(copyButton)).toBe(false);
  });

  it("keeps the CopyLinkButton overlay working as a sibling of the restored <a> tile for YOUTUBE (no invalid nesting)", () => {
    const creator = makeCreator({
      platform: "YOUTUBE",
      topVideos: [
        {
          id: "v1",
          thumbnailUrl: null,
          postUrl: "https://www.youtube.com/shorts/abc123",
          viewCount: 500,
          likeCount: 50,
        },
      ],
    });
    const { container } = render(<PopularCreatorCard creator={creator} />);
    const copyButton = container.querySelector('button[aria-label="Copy YouTube link"]');
    expect(copyButton).toBeTruthy();
    const tileAnchor = container.querySelector('a[aria-label^="Open video with"]');
    expect(tileAnchor).toBeTruthy();
    // The copy button is NOT a descendant of the tile anchor (sibling overlay).
    expect(tileAnchor!.contains(copyButton)).toBe(false);
  });
});

describe("PopularCreatorCard recency is a non-issue on the card (owner ruling 2026-07-24)", () => {
  it("shows no recency copy or warning styling for a normal (window-hit) creator", () => {
    const { getByText, queryByText, container } = render(
      <PopularCreatorCard creator={makeCreator({ videoCount: 3, recencyFallback: false })} />,
    );
    expect(getByText("3")).toBeTruthy();
    expect(getByText(/videos/)).toBeTruthy();
    expect(queryByText(/none in last 30 days/)).toBeNull();
    expect(container.querySelector('[class*="amber"]')).toBeNull();
  });

  it("renders a fallback creator's video count identically to a normal one — no visible warning text or amber styling, even though every one of its videos is older than 30 days", () => {
    const { getByText, queryByText, container } = render(
      <PopularCreatorCard
        creator={makeCreator({ videoCount: 199, recencyFallback: true })}
      />,
    );
    expect(getByText("199")).toBeTruthy();
    expect(getByText(/videos/)).toBeTruthy();
    // The old amber "· none in last 30 days" banner is gone — the owner does
    // not care about recency on this card, so nothing should call attention
    // to it by default.
    expect(queryByText(/none in last 30 days/)).toBeNull();
    expect(container.querySelector('[class*="amber"]')).toBeNull();
  });

  it("keeps the fallback state as neutral hover-only metadata (title attribute), not visible copy", () => {
    const { container } = render(
      <PopularCreatorCard
        creator={makeCreator({ videoCount: 199, recencyFallback: true })}
      />,
    );
    const tooltipHost = container.querySelector('[title]');
    expect(tooltipHost).toBeTruthy();
    expect(tooltipHost?.getAttribute("title")).toMatch(/all-time top videos/i);
  });

  it("shows a plain '0 videos' with no recency copy for a creator with genuinely zero videos", () => {
    const { getByText, queryByText, container } = render(
      <PopularCreatorCard
        creator={makeCreator({ videoCount: 0, recencyFallback: false, topVideos: [] })}
      />,
    );
    expect(getByText("0")).toBeTruthy();
    expect(queryByText(/none in last 30 days/)).toBeNull();
    expect(container.querySelector('[title]')).toBeNull();
  });
});

describe("PopularCreatorCard — unresolved ref: placeholder creator (2026-07-26)", () => {
  // Mirrors production exactly: 44 `ref:` PublicCreator rows all carry NULL
  // displayName/profilePicUrl/followerCount and exactly one video.
  function makePlaceholderCreator(
    over: Partial<PopularCreatorCardData> = {},
  ): PopularCreatorCardData {
    return makeCreator({
      username: "ref:instagram:3939052140709388932",
      displayName: null,
      profilePicUrl: null,
      followerCount: null,
      videoCount: 1,
      topVideos: [
        {
          id: "v1",
          thumbnailUrl: "https://scontent.cdninstagram.com/v/t1.jpg?sig=a",
          postUrl: "https://www.instagram.com/p/v1/",
          viewCount: 2_881_207,
          likeCount: 12_000,
        },
      ],
      ...over,
    });
  }

  it("renders NO <a> pointing at instagram.com/tiktok.com — the name line is a plain, non-clickable span", () => {
    const { container } = render(
      <PopularCreatorCard creator={makePlaceholderCreator()} />,
    );
    const anchors = Array.from(container.querySelectorAll("a"));
    for (const a of anchors) {
      const href = a.getAttribute("href") ?? "";
      expect(href).not.toMatch(/instagram\.com|tiktok\.com/);
    }
  });

  it("never renders the raw ref:instagram:… placeholder key anywhere in the DOM", () => {
    const { container } = render(
      <PopularCreatorCard creator={makePlaceholderCreator()} />,
    );
    expect(container.textContent).not.toContain("ref:instagram:3939052140709388932");
  });

  it("renders 'Unknown creator' instead of the raw placeholder key on the name line", () => {
    const { getByText } = render(
      <PopularCreatorCard creator={makePlaceholderCreator()} />,
    );
    expect(getByText("Unknown creator")).toBeTruthy();
  });

  it("suppresses the @handle line entirely (no @ref:instagram:… text)", () => {
    const { container } = render(
      <PopularCreatorCard creator={makePlaceholderCreator()} />,
    );
    expect(container.textContent).not.toMatch(/@ref:/i);
  });

  it("does NOT render the ArrowUpRight external-link affordance for the un-linked name", () => {
    const { container } = render(
      <PopularCreatorCard creator={makePlaceholderCreator()} />,
    );
    // ArrowUpRight only ever renders inside the profile <a> — asserting no
    // anchor covers this too, but pin the icon absence directly since it's
    // exactly the "looks clickable but isn't" affordance we must avoid.
    expect(container.querySelector("svg.lucide-arrow-up-right")).toBeNull();
  });

  it("still renders its video thumbnail — an unresolved profile must not hide the content", () => {
    const { container } = render(
      <PopularCreatorCard creator={makePlaceholderCreator()} />,
    );
    const srcs = Array.from(container.querySelectorAll("img")).map((i) =>
      i.getAttribute("src"),
    );
    expect(srcs).toContain("/api/thumbnail?id=v1&type=PUBLIC_CREATOR_VIDEO");
  });

  it("passes subtitle: null (not the placeholder key) into onOpenVideo when a tile is clicked", () => {
    const onOpenVideo = vi.fn();
    const { container } = render(
      <PopularCreatorCard creator={makePlaceholderCreator()} onOpenVideo={onOpenVideo} />,
    );
    const tile = container.querySelector('button[aria-label^="Play video with"]');
    expect(tile).toBeTruthy();
    fireEvent.click(tile!);
    expect(onOpenVideo).toHaveBeenCalledWith(
      expect.objectContaining({ subtitle: null }),
    );
  });

  // Control: a normal (real-handle) creator must render EXACTLY as before —
  // same anchor, same icon, same handle line. Regression guard against the
  // b1/b2 change accidentally widening beyond placeholder rows.
  it("control: a normal resolved creator still renders its profile anchor, icon, and @handle line", () => {
    const { container, getByText } = render(
      <PopularCreatorCard creator={makeCreator()} />,
    );
    const anchors = Array.from(container.querySelectorAll("a"));
    expect(anchors).toHaveLength(1);
    expect(anchors[0].getAttribute("href")).toBe("https://www.instagram.com/creator/");
    expect(anchors[0].querySelector("svg.lucide-arrow-up-right")).toBeTruthy();
    expect(getByText("@creator")).toBeTruthy();
    expect(container.textContent).not.toContain("Unknown creator");
  });
});
