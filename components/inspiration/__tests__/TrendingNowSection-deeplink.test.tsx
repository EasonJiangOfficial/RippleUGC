// @vitest-environment jsdom
/**
 * `/inspiration?video=<id>` — the Discord trending drop's deep link. The
 * section fetches the video BY ID (so it opens even off the first grid page),
 * opens the slide-out on it, and closing clears `?video=`. An unknown id
 * leaves the plain library and drops the param.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { TrendingNowSection } from "@/components/inspiration/TrendingNowSection";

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

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));

// The real slide-out pulls campaigns, a player and a toast context; this test
// only cares WHICH item it was asked to open.
vi.mock("@/components/inspiration/AddToPlannerSlideout", () => ({
  AddToPlannerSlideout: ({ item, onClose }: { item: { id: string } | null; onClose: () => void }) =>
    item ? (
      <div data-testid="slideout">
        open:{item.id}
        <button type="button" onClick={onClose}>
          close
        </button>
      </div>
    ) : null,
}));

const gridItem = {
  id: "tv1",
  platform: "INSTAGRAM",
  creatorHandle: "creator",
  caption: "caption",
  hook: null,
  format: null,
  thumbnailUrl: null,
  postUrl: "https://www.instagram.com/p/abc/",
  viewCount: 9000,
  velocity: 120,
  trendScore: 42,
  direction: "steady",
  postedAt: null,
  source: "TREND_VIDEO",
};
// Not in the grid response — proves the by-id fetch, not a grid lookup.
const linked = { ...gridItem, id: "pcv-off-page", source: "PUBLIC_CREATOR" };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const originalFetch = globalThis.fetch;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/inspiration/trending/pcv-off-page") return json({ item: linked });
    if (url.startsWith("/api/inspiration/trending/")) return json({ error: "Not found" }, 404);
    return json({ items: [gridItem] });
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  window.history.replaceState(null, "", "/");
});

describe("TrendingNowSection deep link", () => {
  it("opens the slide-out on the linked video, fetched by id, and closing clears ?video=", async () => {
    window.history.replaceState(null, "", "/inspiration?video=pcv-off-page");
    render(<TrendingNowSection selectedNiche={null} selectedNicheName={null} deepLinkVideoId="pcv-off-page" />);

    expect(await screen.findByTestId("slideout")).toHaveTextContent("open:pcv-off-page");
    expect(fetchMock).toHaveBeenCalledWith("/api/inspiration/trending/pcv-off-page");
    expect(window.location.search).toBe("?video=pcv-off-page");

    fireEvent.click(screen.getByText("close"));
    expect(screen.queryByTestId("slideout")).toBeNull();
    expect(window.location.pathname).toBe("/inspiration");
    expect(window.location.search).toBe("");
  });

  it("an unknown id falls back to the plain library: no slide-out, grid renders, param dropped", async () => {
    window.history.replaceState(null, "", "/inspiration?video=gone");
    render(<TrendingNowSection selectedNiche={null} selectedNicheName={null} deepLinkVideoId="gone" />);

    await waitFor(() => expect(window.location.search).toBe(""));
    expect(fetchMock).toHaveBeenCalledWith("/api/inspiration/trending/gone");
    expect(await screen.findByLabelText(/Preview caption by/)).toBeInTheDocument();
    expect(screen.queryByTestId("slideout")).toBeNull();
  });

  it("no deep link: no by-id fetch, slide-out closed", async () => {
    render(<TrendingNowSection selectedNiche={null} selectedNicheName={null} />);
    await screen.findByLabelText(/Preview caption by/);
    expect(fetchMock.mock.calls.map((c) => String(c[0])).some((u) => u.startsWith("/api/inspiration/trending/"))).toBe(false);
    expect(screen.queryByTestId("slideout")).toBeNull();
  });
});

describe("/inspiration page reads ?video=", () => {
  it("passes the param down as deepLinkVideoId; absent or repeated params pass null", async () => {
    const { default: Page } = await import("@/app/inspiration/page");
    const el = (await Page({ searchParams: Promise.resolve({ video: "tv1" }) })) as { props: { deepLinkVideoId: unknown } };
    expect(el.props.deepLinkVideoId).toBe("tv1");
    const none = (await Page({ searchParams: Promise.resolve({}) })) as { props: { deepLinkVideoId: unknown } };
    expect(none.props.deepLinkVideoId).toBeNull();
    const many = (await Page({ searchParams: Promise.resolve({ video: ["a", "b"] }) })) as { props: { deepLinkVideoId: unknown } };
    expect(many.props.deepLinkVideoId).toBeNull();
  });
});
