// @vitest-environment jsdom
/**
 * Brand dashboard — LATEST POSTS section (app/brand/dashboard/
 * LatestPostsSection): newest-first post rows with a caption "more" expander,
 * platform-colored @handles, the shared ChartCard shell (subtitle carries the
 * "· N total" count), and Prev/Next cursor pagination.
 *
 * Pinned:
 *  - Mounts with ONE page-0 fetch (offset 0, limit 5) and renders the row
 *    fields: caption, @handle, platform color chip, age, views + likes.
 *  - Cross-platform copies are SEPARATE rows (no client-side dedup) — the
 *    no-dedup contract is by design, end-to-end.
 *  - Long captions truncate with an inline "more" → full caption + "less".
 *  - PAGE-BASED pagination (owner 2026-07-21, replaces "View All N Posts"):
 *    "Next" REPLACES the page via the server cursor at the fixed limit 5,
 *    "Prev" steps back, and a 1-based "X–Y of N" indicator sits between them.
 *  - Error split: INITIAL failure → full-card error + Retry; a PAGE
 *    NAVIGATION failure → inline alert that KEEPS the visible rows.
 *  - Empty state renders when the brand has no posts.
 *
 * recharts + framer-motion are stubbed to inert passthroughs (jsdom has no
 * SVG/animation); we assert on the plain DOM + the fetcher interactions.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";

vi.mock("recharts", () => {
  const Passthrough = ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", null, children);
  const names = [
    "ResponsiveContainer",
    "BarChart",
    "Bar",
    "XAxis",
    "YAxis",
    "CartesianGrid",
    "Tooltip",
    "Cell",
    "PieChart",
    "Pie",
    "AreaChart",
    "Area",
    "LineChart",
    "Line",
    "Legend",
  ];
  return Object.fromEntries(names.map((n) => [n, Passthrough]));
});

vi.mock("framer-motion", () => ({
  motion: new Proxy(
    {},
    {
      get:
        (_t, tag: string) =>
        ({
          children,
          ...rest
        }: {
          children?: React.ReactNode;
          [k: string]: unknown;
        }) => {
          const {
            initial: _i,
            animate: _a,
            transition: _tr,
            whileHover: _wh,
            whileTap: _wt,
            exit: _e,
            ...dom
          } = rest as Record<string, unknown>;
          return React.createElement(tag, dom, children);
        },
    },
  ),
}));

import { LatestPostsSection } from "@/app/brand/dashboard/LatestPostsSection";
import type { FetchLatestPosts } from "@/app/brand/dashboard/LatestPostsSection";
import type {
  LatestPost,
  LatestPostsPage,
} from "@/lib/community/dashboard-types";
import { NO_VIEW_READING } from "@/lib/format-views";

function post(id: string, over: Partial<LatestPost> = {}): LatestPost {
  return {
    postId: `row-${id}`,
    platformPostId: id,
    permalinkUrl: null,
    platform: "INSTAGRAM",
    username: "alice_ig",
    caption: id,
    thumbnailUrl: `https://thumb/${id}.jpg`,
    views: 192,
    likes: 6,
    postedAt: "2026-06-08T18:00:00.000Z",
    ...over,
  };
}

function page(
  posts: LatestPost[],
  nextOffset: number | null,
  total: number,
): LatestPostsPage {
  return { posts, nextOffset, total };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("LatestPostsSection · rows + header", () => {
  it("fetches ONE page-0 batch on mount (offset 0, limit 5) and shows the N-total subtitle in the shared ChartCard shell", async () => {
    const fetcher = vi.fn<FetchLatestPosts>(async () =>
      page([post("p1")], null, 1),
    );
    render(<LatestPostsSection fetchLatestPosts={fetcher} />);
    expect(await screen.findByText("p1")).toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith({ offset: 0, limit: 5 });
    // The total lives in the ChartCard subtitle (Top-videos convention) …
    expect(screen.getByText(/· 1 total$/)).toBeInTheDocument();
    // … and the card renders on the SAME `.chart-card` surface every other
    // dashboard visual uses (owner: "make them the same vibe").
    expect(
      screen.getByText("Latest Posts").closest(".chart-card"),
    ).not.toBeNull();
  });

  it("renders the row fields: caption, colored @handle, age, bold views + muted likes", async () => {
    const fetcher = vi.fn<FetchLatestPosts>(async () =>
      page([post("my caption", { views: 12_500, likes: 6 })], null, 1),
    );
    render(<LatestPostsSection fetchLatestPosts={fetcher} />);
    const caption = await screen.findByText("my caption");
    const row = within(caption.closest("li")!);
    expect(row.getByText("@alice_ig")).toBeInTheDocument();
    expect(row.getByText(/ago/)).toBeInTheDocument();
    expect(row.getByText("12.5K")).toBeInTheDocument();
    expect(row.getByText("views")).toBeInTheDocument();
    expect(row.getByText("6 likes")).toBeInTheDocument();
  });

  it("renders cross-platform copies as SEPARATE rows (no client dedup, by design)", async () => {
    const fetcher = vi.fn<FetchLatestPosts>(async () =>
      page(
        [
          post("ig-copy", { caption: "same video" }),
          post("tt-copy", {
            caption: "same video",
            platform: "TIKTOK",
            username: "alice_tt",
          }),
        ],
        null,
        2,
      ),
    );
    render(<LatestPostsSection fetchLatestPosts={fetcher} />);
    expect(await screen.findAllByText("same video")).toHaveLength(2);
    expect(screen.getByText("@alice_ig")).toBeInTheDocument();
    expect(screen.getByText("@alice_tt")).toBeInTheDocument();
  });

  it("suppresses the age for an epoch postedAt (missing date) instead of '56 years ago'", async () => {
    const fetcher = vi.fn<FetchLatestPosts>(async () =>
      page([post("no-date", { postedAt: "1970-01-01T00:00:00.000Z" })], null, 1),
    );
    render(<LatestPostsSection fetchLatestPosts={fetcher} />);
    const row = within((await screen.findByText("no-date")).closest("li")!);
    expect(row.queryByText(/years ago/)).toBeNull();
    expect(row.getByText("@alice_ig")).toBeInTheDocument();
  });

  it("falls back to the platform name when the row has no handle, and 'No caption' when empty", async () => {
    const fetcher = vi.fn<FetchLatestPosts>(async () =>
      page([post("p1", { username: null, caption: null })], null, 1),
    );
    render(<LatestPostsSection fetchLatestPosts={fetcher} />);
    expect(await screen.findByText("No caption")).toBeInTheDocument();
    expect(screen.getByText("Instagram")).toBeInTheDocument();
  });
});

describe("LatestPostsSection · caption 'more' expander", () => {
  const LONG =
    "This is a deliberately long caption that keeps going well past the ninety-character preview threshold to force the inline expander.";

  it("truncates a long caption and expands to the FULL text via 'more' (then collapses via 'less')", async () => {
    const fetcher = vi.fn<FetchLatestPosts>(async () =>
      page([post("p1", { caption: LONG })], null, 1),
    );
    render(<LatestPostsSection fetchLatestPosts={fetcher} />);
    const more = await screen.findByRole("button", { name: "more" });
    // Preview only — the full text is NOT in the document yet.
    expect(screen.queryByText(LONG, { exact: false })).toBeNull();
    expect(screen.getByText(/…/)).toBeInTheDocument();

    fireEvent.click(more);
    expect(screen.getByText(LONG, { exact: false })).toBeInTheDocument();

    // Collapses back via "less".
    fireEvent.click(screen.getByRole("button", { name: "less" }));
    expect(screen.queryByText(LONG, { exact: false })).toBeNull();
    expect(screen.getByRole("button", { name: "more" })).toBeInTheDocument();
  });

  it("a short caption renders whole with NO expander", async () => {
    const fetcher = vi.fn<FetchLatestPosts>(async () =>
      page([post("p1", { caption: "short and sweet" })], null, 1),
    );
    render(<LatestPostsSection fetchLatestPosts={fetcher} />);
    expect(await screen.findByText("short and sweet")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "more" })).toBeNull();
  });
});

describe("LatestPostsSection · Prev/Next page pagination", () => {
  /** 60-post dataset served in fixed 5-row pages. */
  const dataset = (offset: number, limit: number) => {
    const n = Math.min(limit, 60 - offset);
    const posts = Array.from({ length: n }, (_, i) => post(`p${offset + i}`));
    const next = offset + n < 60 ? offset + n : null;
    return page(posts, next, 60);
  };

  it('"Next" REPLACES the page via the server cursor at the fixed limit 5, with the "X–Y of N" indicator', async () => {
    const fetcher = vi.fn<FetchLatestPosts>(async ({ offset, limit }) =>
      dataset(offset, limit),
    );
    render(<LatestPostsSection fetchLatestPosts={fetcher} />);
    expect(await screen.findByText("p0")).toBeInTheDocument();
    expect(screen.getByLabelText("Latest posts page")).toHaveTextContent(
      "1–5 of 60",
    );
    expect(screen.getByText("Prev")).toBeDisabled();

    fireEvent.click(screen.getByText("Next"));
    await waitFor(() =>
      expect(fetcher).toHaveBeenLastCalledWith({ offset: 5, limit: 5 }),
    );
    // REPLACED, not appended.
    expect(await screen.findByText("p5")).toBeInTheDocument();
    expect(screen.queryByText("p0")).toBeNull();
    expect(screen.getByLabelText("Latest posts page")).toHaveTextContent(
      "6–10 of 60",
    );
    expect(screen.getByText("Prev")).toBeEnabled();
  });

  it('"Prev" steps back one page and disables at the first page', async () => {
    const fetcher = vi.fn<FetchLatestPosts>(async ({ offset, limit }) =>
      dataset(offset, limit),
    );
    render(<LatestPostsSection fetchLatestPosts={fetcher} />);
    fireEvent.click(await screen.findByText("Next"));
    expect(await screen.findByText("p5")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Prev"));
    await waitFor(() =>
      expect(fetcher).toHaveBeenLastCalledWith({ offset: 0, limit: 5 }),
    );
    expect(await screen.findByText("p0")).toBeInTheDocument();
    expect(screen.queryByText("p5")).toBeNull();
    expect(screen.getByLabelText("Latest posts page")).toHaveTextContent(
      "1–5 of 60",
    );
    expect(screen.getByText("Prev")).toBeDisabled();
  });

  it('"Next" disables when the cursor is exhausted on the last page', async () => {
    const fetcher = vi.fn<FetchLatestPosts>(async ({ offset }) =>
      offset === 0 ? page([post("p0")], 1, 2) : page([post("p1")], null, 2),
    );
    render(<LatestPostsSection fetchLatestPosts={fetcher} />);
    fireEvent.click(await screen.findByText("Next"));
    expect(await screen.findByText("p1")).toBeInTheDocument();
    expect(screen.getByText("Next")).toBeDisabled();
    expect(screen.getByLabelText("Latest posts page")).toHaveTextContent(
      "2–2 of 2",
    );
  });

  it("no pager at all when the first page already holds everything", async () => {
    const fetcher = vi.fn<FetchLatestPosts>(async () =>
      page([post("p0")], null, 1),
    );
    render(<LatestPostsSection fetchLatestPosts={fetcher} />);
    expect(await screen.findByText("p0")).toBeInTheDocument();
    expect(screen.queryByText("Prev")).toBeNull();
    expect(screen.queryByText("Next")).toBeNull();
    expect(screen.queryByText(/View All/)).toBeNull();
  });
});

describe("LatestPostsSection · empty + error states", () => {
  it("renders the empty state when the brand has no posts", async () => {
    const fetcher = vi.fn<FetchLatestPosts>(async () => page([], null, 0));
    render(<LatestPostsSection fetchLatestPosts={fetcher} />);
    expect(await screen.findByText(/No posts yet/)).toBeInTheDocument();
    expect(screen.queryByText(/View All/)).toBeNull();
  });

  it("an INITIAL-load failure shows the full-card error and Retry recovers", async () => {
    const fetcher = vi
      .fn<FetchLatestPosts>()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(page([post("recovered")], null, 1));
    render(<LatestPostsSection fetchLatestPosts={fetcher} />);
    expect(await screen.findByText("boom")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Retry"));
    expect(await screen.findByText("recovered")).toBeInTheDocument();
  });

  it("a failed page navigation KEEPS the visible rows and surfaces an INLINE alert with retry", async () => {
    const fetcher = vi
      .fn<FetchLatestPosts>()
      .mockResolvedValueOnce(page([post("p0")], 1, 3))
      .mockRejectedValueOnce(new Error("nav-failed"))
      .mockResolvedValueOnce(page([post("p1")], null, 3));
    render(<LatestPostsSection fetchLatestPosts={fetcher} />);
    fireEvent.click(await screen.findByText("Next"));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("nav-failed");
    // Visible rows survive the navigation failure.
    expect(screen.getByText("p0")).toBeInTheDocument();

    // Inline retry re-attempts the SAME navigation (replacing the page) and
    // clears the alert.
    fireEvent.click(within(alert).getByText("Retry"));
    expect(await screen.findByText("p1")).toBeInTheDocument();
    expect(screen.queryByText("p0")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("LatestPostsSection · thumbnail video click-through", () => {
  it("a permalink row wraps the thumbnail in a new-tab anchor to the post", async () => {
    const fetcher = vi.fn<FetchLatestPosts>(async () =>
      page(
        [
          post("perma", {
            permalinkUrl: "https://www.instagram.com/reel/ABC123/",
          }),
        ],
        null,
        1,
      ),
    );
    render(<LatestPostsSection fetchLatestPosts={fetcher} />);
    await screen.findByText("perma");
    const link = screen.getByRole("link", {
      name: "Open this post on the platform",
    });
    expect(link).toHaveAttribute(
      "href",
      "https://www.instagram.com/reel/ABC123/",
    );
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", expect.stringContaining("noopener"));
  });

  it("a TikTok row without a permalink links to the constructed @handle/video URL", async () => {
    const fetcher = vi.fn<FetchLatestPosts>(async () =>
      page(
        [
          post("7300000000000000001", {
            platform: "TIKTOK",
            username: "alice_tt",
          }),
        ],
        null,
        1,
      ),
    );
    render(<LatestPostsSection fetchLatestPosts={fetcher} />);
    await screen.findByText("7300000000000000001");
    expect(
      screen.getByRole("link", { name: "Open this post on the platform" }),
    ).toHaveAttribute(
      "href",
      "https://www.tiktok.com/@alice_tt/video/7300000000000000001",
    );
  });

  it("an unresolvable post (numeric IG id, no permalink) renders NO link — never a dead one", async () => {
    const fetcher = vi.fn<FetchLatestPosts>(async () =>
      page([post("17900000000000000", { permalinkUrl: null })], null, 1),
    );
    render(<LatestPostsSection fetchLatestPosts={fetcher} />);
    await screen.findByText("17900000000000000");
    expect(
      screen.queryByRole("link", { name: "Open this post on the platform" }),
    ).toBeNull();
    // The thumbnail itself still renders (plain, non-link).
    expect(screen.getByAltText("17900000000000000")).toBeInTheDocument();
  });
});

describe("LatestPostsSection · thumbnail self-heal wiring", () => {
  it("a row with NO stored thumbnail starts at the heal endpoint keyed by the ROW id", async () => {
    const fetcher = vi.fn<FetchLatestPosts>(async () =>
      page([post("healme", { thumbnailUrl: null })], null, 1),
    );
    render(
      <LatestPostsSection
        fetchLatestPosts={fetcher}
        thumbnailHealUrl={(postId) => `/api/brand/posts/${postId}/thumbnail`}
      />,
    );
    await screen.findByText("healme");
    // The PlatformPost ROW id (postId, "row-healme") keys the heal endpoint —
    // NOT the platform-native platformPostId.
    expect(screen.getByAltText("healme")).toHaveAttribute(
      "src",
      "/api/brand/posts/row-healme/thumbnail",
    );
  });

  it("without a heal builder, a missing thumbnail falls to the placeholder (no broken img)", async () => {
    const fetcher = vi.fn<FetchLatestPosts>(async () =>
      page([post("nofallback", { thumbnailUrl: null })], null, 1),
    );
    render(<LatestPostsSection fetchLatestPosts={fetcher} />);
    await screen.findByText("nofallback");
    expect(screen.queryByAltText("nofallback")).toBeNull();
  });

  it("a stored thumbnail renders directly and heals on error", async () => {
    const fetcher = vi.fn<FetchLatestPosts>(async () =>
      page([post("erroring")], null, 1),
    );
    render(
      <LatestPostsSection
        fetchLatestPosts={fetcher}
        thumbnailHealUrl={(postId) => `/api/brand/posts/${postId}/thumbnail`}
      />,
    );
    await screen.findByText("erroring");
    const img = screen.getByAltText("erroring");
    expect(img).toHaveAttribute("src", "https://thumb/erroring.jpg");
    fireEvent.error(img);
    expect(screen.getByAltText("erroring")).toHaveAttribute(
      "src",
      "/api/brand/posts/row-erroring/thumbnail",
    );
  });
});

describe("LatestPostsSection · never-measured per-post views", () => {
  it("renders a dash, never the digit 0, for 0/null/undefined views", async () => {
    for (const missing of [0, null, undefined]) {
      const fetcher = vi.fn<FetchLatestPosts>(async () =>
        page(
          [post("unmeasured", { views: missing as unknown as number, likes: 6 })],
          null,
          1,
        ),
      );
      const { unmount } = render(
        <LatestPostsSection fetchLatestPosts={fetcher} />,
      );
      const row = within((await screen.findByText("unmeasured")).closest("li")!);
      const shown = (row.getByText("views").previousElementSibling?.textContent ?? "").trim();
      expect(shown).toBe(NO_VIEW_READING);
      expect(shown).not.toBe("0");
      expect(shown).not.toMatch(/\d/);
      expect(row.getByText("6 likes")).toBeInTheDocument();
      unmount();
    }
  });
});
