// @vitest-environment jsdom
/**
 * CROSS-SURFACE WIDGET PARITY (owner: "Components share the same information
 * on the brand side, the community side, and the creator side… There are
 * different variations of the component when they should be the same. The
 * only difference should be the colors… there should be the same options on
 * all the components… Why is the load limit different on the top
 * post-component? All these components should have the same behavior.")
 *
 * Pins the unification contract for the shared dashboard widgets, rendered
 * EXACTLY as each surface mounts them (same props each page passes):
 *
 *  - Top videos (BrandTopVideos): identical option sets on every surface —
 *    Day/Week/Month/All time/Custom range tabs (brand + community; the
 *    creator dashboard's PAGE-level selector owns the range instead, so the
 *    card-level tabs are hidden there BY DESIGN — the only sanctioned
 *    difference), the same Views ↓/Newest ↓ sort toggle everywhere, and the
 *    same 5-per-page Prev/Next pager with a "1–5 of N" indicator.
 *  - Latest posts (LatestPostsSection): the same fixed limit-5 page fetch and
 *    Prev/Next pager on every surface.
 *  - Top creators (BrandTopCreators, brand-only): the SAME range option set
 *    and the SAME 5-per-page Prev/Next pager as its Top-videos sibling — no
 *    "Show more" append divergence.
 *  - Card shell: every widget sits on the shared `.chart-card` surface (one
 *    border/elevation idiom; per-surface differences are accent + data scope
 *    ONLY).
 *
 * The org-dashboard payload bake is pinned server-side too: see
 * lib/dashboard/org-dashboard.ts (TOP_VIDEOS_DEFAULT_LIMIT bake) — the
 * community first paint showed 12 rows while every other path showed 5.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";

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

vi.mock("framer-motion", () => {
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileHover, whileTap, ...rest } =
            props;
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

import { BrandTopVideos } from "@/app/brand/dashboard/BrandTopVideosSection";
import type { FetchTopVideos } from "@/app/brand/dashboard/BrandTopVideosSection";
import { LatestPostsSection } from "@/app/brand/dashboard/LatestPostsSection";
import type { FetchLatestPosts } from "@/app/brand/dashboard/LatestPostsSection";
import { BrandTopCreators } from "@/app/brand/dashboard/BrandTopCreatorsSection";
import type { FetchTopCreators } from "@/app/brand/dashboard/BrandTopCreatorsSection";
import type {
  LatestPost,
  TopCreator,
  TopVideo,
} from "@/lib/community/dashboard-types";

// ── fixtures ────────────────────────────────────────────────────────────────

function video(id: string): TopVideo {
  return {
    postId: `row-${id}`,
    platformPostId: id,
    platform: "INSTAGRAM",
    thumbnailUrl: `https://thumb/${id}.jpg`,
    permalinkUrl: null,
    caption: id,
    views: 100,
    likes: 5,
    comments: 1,
    creatorId: "c1",
    creatorName: "Creator",
    username: "creator_ig",
    creatorEmail: null,
    postedAt: "2026-06-08T18:00:00.000Z",
  };
}

function latestPost(id: string): LatestPost {
  return {
    postId: `row-${id}`,
    platformPostId: id,
    permalinkUrl: null,
    platform: "INSTAGRAM",
    username: "creator_ig",
    caption: id,
    thumbnailUrl: `https://thumb/${id}.jpg`,
    views: 10,
    likes: 1,
    postedAt: "2026-06-08T18:00:00.000Z",
  };
}

function topCreator(id: string): TopCreator {
  return {
    creatorId: id,
    name: `Name ${id}`,
    email: null,
    image: null,
    views: 100,
    videos: 2,
    accounts: [],
  };
}

/** 12-item dataset served in fixed 5-row pages (mirrors the server routes). */
function pagedTopVideos(): FetchTopVideos {
  return vi.fn<FetchTopVideos>(async ({ offset }) => {
    const n = Math.min(5, 12 - offset);
    return {
      videos: Array.from({ length: n }, (_, i) => video(`v${offset + i}`)),
      nextOffset: offset + n < 12 ? offset + n : null,
      total: 12,
      range: "all" as const,
    };
  });
}

function pagedLatestPosts(): FetchLatestPosts {
  return vi.fn<FetchLatestPosts>(async ({ offset, limit }) => {
    const n = Math.min(limit, 12 - offset);
    return {
      posts: Array.from({ length: n }, (_, i) => latestPost(`p${offset + i}`)),
      nextOffset: offset + n < 12 ? offset + n : null,
      total: 12,
    };
  });
}

function pagedTopCreators(): FetchTopCreators {
  return vi.fn<FetchTopCreators>(async ({ offset }) => {
    const n = Math.min(5, 12 - offset);
    return {
      creators: Array.from({ length: n }, (_, i) => topCreator(`c${offset + i}`)),
      nextOffset: offset + n < 12 ? offset + n : null,
      total: 12,
      range: "all" as const,
    };
  });
}

function buttonLabels(group: HTMLElement): string[] {
  return within(group)
    .getAllByRole("button")
    .map((b) => b.textContent ?? "");
}

/** How each surface mounts the Top-videos card (mirrors the three pages). */
const TOP_VIDEOS_SURFACES = {
  brand: {},
  community: {},
  creator: { controlledRange: { range: "all" as const } },
};

const RANGE_LABELS = ["Day", "Week", "Month", "All time", "Custom"];
const SORT_LABELS = ["Views ↓", "Newest ↓"];

beforeEach(() => {
  vi.clearAllMocks();
});

describe("Widget parity · Top videos (one shared component, three surfaces)", () => {
  for (const [surface, extraProps] of Object.entries(TOP_VIDEOS_SURFACES)) {
    it(`${surface}: 5-row first page, "1–5 of 12" pager, Next steps the cursor by 5`, async () => {
      const fetcher = pagedTopVideos();
      const seed = (await fetcher({ range: "all", offset: 0, sort: "views" }))
        .videos;
      vi.mocked(fetcher).mockClear();
      render(
        <BrandTopVideos
          initialVideos={seed}
          fetchTopVideos={fetcher}
          {...extraProps}
        />,
      );
      // The load limit is IDENTICAL on every surface: 5 rows, never 12. The
      // baked seed paints before the first server page, so the indicator
      // reads "1–5" (total unknown yet) — the same on all three surfaces.
      expect(await screen.findByText("v0")).toBeInTheDocument();
      expect(screen.getAllByLabelText(/^rank /)).toHaveLength(5);
      expect(screen.getByLabelText("Top videos page")).toHaveTextContent("1–5");
      // Identical pager behavior: Next replaces the page at cursor 5, and the
      // server total lands in the indicator.
      fireEvent.click(screen.getByText("Next"));
      await waitFor(() =>
        expect(fetcher).toHaveBeenLastCalledWith(
          expect.objectContaining({ offset: 5 }),
        ),
      );
      expect(await screen.findByText("v5")).toBeInTheDocument();
      expect(screen.queryByText("v0")).toBeNull();
      expect(screen.getByLabelText("Top videos page")).toHaveTextContent(
        "6–10 of 12",
      );
    });

    it(`${surface}: identical sort options + shared .chart-card shell`, async () => {
      const fetcher = pagedTopVideos();
      const seed = (await fetcher({ range: "all", offset: 0, sort: "views" }))
        .videos;
      render(
        <BrandTopVideos
          initialVideos={seed}
          fetchTopVideos={fetcher}
          {...extraProps}
        />,
      );
      await screen.findByText("v0");
      expect(
        buttonLabels(screen.getByRole("group", { name: "Top videos sort" })),
      ).toEqual(SORT_LABELS);
      expect(screen.getByText("Top videos").closest(".chart-card")).not.toBeNull();
    });
  }

  it("brand + community render the IDENTICAL range option set; the creator card hides it (page-level selector owns the range — the one sanctioned difference)", async () => {
    for (const surface of ["brand", "community"] as const) {
      const fetcher = pagedTopVideos();
      const { unmount } = render(
        <BrandTopVideos initialVideos={[video("s")]} fetchTopVideos={fetcher} />,
      );
      expect(
        buttonLabels(screen.getByRole("group", { name: "Top videos range" })),
        `range options on ${surface}`,
      ).toEqual(RANGE_LABELS);
      unmount();
    }
    const fetcher = pagedTopVideos();
    render(
      <BrandTopVideos
        initialVideos={[video("s")]}
        fetchTopVideos={fetcher}
        controlledRange={{ range: "all" }}
      />,
    );
    expect(screen.queryByRole("group", { name: "Top videos range" })).toBeNull();
    // Sort stays card-owned even in controlled mode.
    expect(
      screen.getByRole("group", { name: "Top videos sort" }),
    ).toBeInTheDocument();
  });
});

describe("Widget parity · Latest posts (one shared component, three surfaces)", () => {
  // All three dashboards pass only a fetcher + subtitle (+ heal) — the
  // component owns limit/pager, so surfaces CANNOT diverge on either.
  for (const surface of ["brand", "community", "creator"] as const) {
    it(`${surface}: fixed limit-5 page fetch, "1–5 of 12" pager, shared shell`, async () => {
      const fetcher = pagedLatestPosts();
      render(<LatestPostsSection fetchLatestPosts={fetcher} />);
      expect(await screen.findByText("p0")).toBeInTheDocument();
      expect(fetcher).toHaveBeenCalledWith({ offset: 0, limit: 5 });
      expect(screen.getByLabelText("Latest posts page")).toHaveTextContent(
        "1–5 of 12",
      );
      fireEvent.click(screen.getByText("Next"));
      await waitFor(() =>
        expect(fetcher).toHaveBeenLastCalledWith({ offset: 5, limit: 5 }),
      );
      expect(
        screen.getByText("Latest Posts").closest(".chart-card"),
      ).not.toBeNull();
    });
  }
});

describe("Widget parity · Top creators matches its Top-videos sibling (brand)", () => {
  it("same range option set as Top videos", async () => {
    render(<BrandTopCreators fetchTopCreators={pagedTopCreators()} />);
    expect(await screen.findByText("Name c0")).toBeInTheDocument();
    expect(
      buttonLabels(screen.getByRole("group", { name: "Top creators range" })),
    ).toEqual(RANGE_LABELS);
  });

  it('same 5-per-page Prev/Next pager ("1–5 of 12", Next → offset 5) — no "Show more" append', async () => {
    const fetcher = pagedTopCreators();
    render(<BrandTopCreators fetchTopCreators={fetcher} />);
    expect(await screen.findByText("Name c0")).toBeInTheDocument();
    expect(screen.queryByText("Show more")).toBeNull();
    expect(screen.getByLabelText("Top creators page")).toHaveTextContent(
      "1–5 of 12",
    );
    fireEvent.click(screen.getByText("Next"));
    await waitFor(() =>
      expect(fetcher).toHaveBeenLastCalledWith(
        expect.objectContaining({ offset: 5 }),
      ),
    );
    expect(await screen.findByText("Name c5")).toBeInTheDocument();
    // REPLACED, not appended.
    expect(screen.queryByText("Name c0")).toBeNull();
    expect(screen.getByText("Top creators").closest(".chart-card")).not.toBeNull();
  });
});
