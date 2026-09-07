// @vitest-environment jsdom
/**
 * TrendingNowSection — feed tiles are TrendVideo rows and must render through
 * the SELF-HEALING /api/thumbnail route (id + type=TREND_VIDEO) instead of the
 * byte-forwarding proxy that 410s once the stored signed CDN URL expires.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, fireEvent, waitFor } from "@testing-library/react";
import { TrendingNowSection } from "@/components/inspiration/TrendingNowSection";

// framer-motion passthrough (GlassCard / EmptyState). Cached per tag.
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

const feedItem = {
  id: "tv1",
  platform: "INSTAGRAM",
  creatorHandle: "creator",
  caption: "caption",
  hook: "the hook",
  format: "talking head",
  thumbnailUrl: "https://scontent.cdninstagram.com/v/t.jpg?sig=x",
  postUrl: "https://www.instagram.com/p/abc/",
  viewCount: 9000,
  velocity: 120,
  trendScore: 42,
  direction: "rising",
};

const originalFetch = globalThis.fetch;

beforeEach(() => {
  globalThis.fetch = vi.fn(async () =>
    new Response(JSON.stringify({ items: [feedItem] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  ) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("TrendingNowSection thumbnails", () => {
  it("renders feed tiles via the self-healing /api/thumbnail route (TREND_VIDEO)", async () => {
    const { container } = render(
      <TrendingNowSection selectedNiche={null} selectedNicheName={null} />,
    );

    await waitFor(() => {
      expect(container.querySelector("img")).not.toBeNull();
    });
    const img = container.querySelector("img");
    expect(img!.getAttribute("src")).toBe(
      "/api/thumbnail?id=tv1&type=TREND_VIDEO",
    );
  });

  it("swaps to the placeholder when the image errors (onError fallback kept)", async () => {
    const { container } = render(
      <TrendingNowSection selectedNiche={null} selectedNicheName={null} />,
    );
    await waitFor(() => {
      expect(container.querySelector("img")).not.toBeNull();
    });

    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("img")).toBeNull();
  });
});

describe("TrendingNowSection posted date (defect 2 — postedAt, not scrape time)", () => {
  it("renders a relative time derived from postedAt", async () => {
    const fiveHoursAgo = new Date(Date.now() - 5 * 3_600_000).toISOString();
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({ items: [{ ...feedItem, postedAt: fiveHoursAgo }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    ) as unknown as typeof fetch;

    const { getByText } = render(
      <TrendingNowSection selectedNiche={null} selectedNicheName={null} />,
    );

    await waitFor(() => {
      expect(getByText(/hours? ago/i)).toBeTruthy();
    });
  });

  it("omits the date entirely when postedAt is null — never renders a scrape date or an epoch artifact", async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({ items: [{ ...feedItem, postedAt: null }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    ) as unknown as typeof fetch;

    const { container, queryByText } = render(
      <TrendingNowSection selectedNiche={null} selectedNicheName={null} />,
    );

    await waitFor(() => {
      expect(container.querySelector("img")).not.toBeNull();
    });
    expect(queryByText(/ago/i)).toBeNull();
    expect(queryByText(/1970|56 years/i)).toBeNull();
  });
});

/**
 * Owner pass, 2026-08 (verbatim, over the Trending now screenshot): "remove
 * live feed and video counter". Behavioural counterpart to the source guard in
 * inspiration-header-simplification.test.ts — that one pins the call site, this
 * one pins what actually reaches the DOM.
 */
describe("TrendingNowSection · simplified header (owner: remove live feed and video counter)", () => {
  it("renders no 'Live feed' eyebrow", async () => {
    const { container, queryByText } = render(
      <TrendingNowSection selectedNiche={null} selectedNicheName={null} />,
    );
    await waitFor(() => {
      expect(container.querySelector("img")).not.toBeNull();
    });
    expect(queryByText(/live feed/i)).toBeNull();
  });

  it("renders no 'N videos' counter pill", async () => {
    const { container, queryByText } = render(
      <TrendingNowSection selectedNiche={null} selectedNicheName={null} />,
    );
    await waitFor(() => {
      expect(container.querySelector("img")).not.toBeNull();
    });
    // Exact-shape match: the pill was the whole text content of its <span>.
    expect(queryByText(/^\d+ videos$/)).toBeNull();
  });

  /**
   * ⛔ 2026-08-31: HE DID ASK, and this assertion is inverted rather than
   * deleted. The owner sent one screenshot per section captioned *"remove
   * this subtext"* / *"same with this"*. The title stays and now carries the
   * section on its own; the sentence must not grow back.
   */
  it("renders the title, and NOT the subtext under it", async () => {
    const { container } = render(
      <TrendingNowSection selectedNiche={null} selectedNicheName={null} />,
    );
    await waitFor(() => {
      expect(container.querySelector("img")).not.toBeNull();
    });
    expect(container.textContent).toContain("Trending");
    expect(container.textContent).not.toContain("The fastest-moving videos");
  });
});
