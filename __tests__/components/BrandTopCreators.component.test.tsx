// @vitest-environment jsdom
/**
 * Brand dashboard — Top Creators card (app/brand/dashboard/
 * BrandTopCreatorsSection), rendered side-by-side with Top Videos. Owner ask:
 * "you use to have the top creators next to the top videos. I kinda want to
 * see who is the top creator of the day week month custom just like the Top
 * videos" + "click on... their account on the top creator list".
 *
 * Pinned:
 *  - Page 0 of the all-time ranking loads on MOUNT (no baked-in seed) and
 *    renders ranked rows: rank, name, email, views, video count.
 *  - Each per-platform handle chip is an ANCHOR to the creator's public
 *    profile on that platform (new tab, noopener) — one chip per account when
 *    a creator is on several platforms.
 *  - An unconstructible profile URL (unknown platform) renders a NON-LINK.
 *  - The Day/Week/Month/All time/Custom tabs refetch and REPLACE the list;
 *    Custom only fetches once BOTH dates are set.
 *  - Prev/Next PAGE the ranking via the server cursor ("1–5 of N") — the
 *    unified dashboard pager (replaces the old "Show more" append).
 *  - An initial-load failure shows the full-card error + Retry.
 *
 * framer-motion is stubbed to inert passthroughs CACHED PER TAG (an uncached
 * Proxy mock remounts the subtree on every render).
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

import { BrandTopCreators } from "@/app/brand/dashboard/BrandTopCreatorsSection";
import type { FetchTopCreators } from "@/app/brand/dashboard/BrandTopCreatorsSection";
import type {
  TopCreator,
  TopCreatorsPage,
} from "@/lib/community/dashboard-types";

function creator(
  id: string,
  overrides: Partial<TopCreator> = {},
): TopCreator {
  return {
    creatorId: id,
    name: `Name ${id}`,
    email: `${id}@example.com`,
    image: null,
    views: 1000,
    videos: 3,
    accounts: [{ platform: "INSTAGRAM", username: `${id}_ig` }],
    ...overrides,
  };
}

function pageOf(
  creators: TopCreator[],
  nextOffset: number | null,
  total: number,
  range: TopCreatorsPage["range"] = "all",
): TopCreatorsPage {
  return { creators, nextOffset, total, range };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("BrandTopCreators · mount + ranked rows", () => {
  it("loads page 0 of the all-time ranking on mount and renders ranked rows", async () => {
    const fetcher = vi.fn<FetchTopCreators>(async () =>
      pageOf(
        [
          creator("alice", { views: 125_000, videos: 12 }),
          creator("bob", { views: 4_000, videos: 1 }),
        ],
        null,
        2,
      ),
    );
    render(<BrandTopCreators fetchTopCreators={fetcher} />);

    await waitFor(() =>
      expect(fetcher).toHaveBeenCalledWith(
        expect.objectContaining({ range: "all", offset: 0 }),
      ),
    );

    // Rank 1: name, email, views, de-duped video count.
    const li1 = (await screen.findByLabelText("rank 1")).closest("li")!;
    const row1 = within(li1);
    expect(row1.getByText("Name alice")).toBeInTheDocument();
    expect(row1.getByText("alice@example.com")).toBeInTheDocument();
    expect(row1.getByText("125.0K")).toBeInTheDocument();
    expect(row1.getByText("views")).toBeInTheDocument();
    // The count line is split text nodes ("12" + " video" + "s") — assert on
    // the row's combined text instead of a single node.
    expect(li1.textContent).toContain("12 videos");

    // Rank 2 follows the server order (singular video label).
    const li2 = screen.getByLabelText("rank 2").closest("li")!;
    expect(within(li2).getByText("Name bob")).toBeInTheDocument();
    expect(li2.textContent).toContain("1 video");
    expect(li2.textContent).not.toContain("1 videos");
  });

  it("renders the Day/Week/Month/All time/Custom range tabs", async () => {
    const fetcher = vi.fn<FetchTopCreators>(async () => pageOf([], null, 0));
    render(<BrandTopCreators fetchTopCreators={fetcher} />);
    const group = screen.getByRole("group", { name: "Top creators range" });
    for (const label of ["Day", "Week", "Month", "All time", "Custom"]) {
      expect(within(group).getByText(label)).toBeInTheDocument();
    }
    await waitFor(() => expect(fetcher).toHaveBeenCalled());
  });
});

describe("BrandTopCreators · profile click-throughs", () => {
  it("each per-platform handle chip links the creator's profile (new tab, noopener)", async () => {
    const fetcher = vi.fn<FetchTopCreators>(async () =>
      pageOf(
        [
          creator("multi", {
            accounts: [
              { platform: "INSTAGRAM", username: "multi_ig" },
              { platform: "TIKTOK", username: "multi_tt" },
              { platform: "YOUTUBE", username: "multi_yt" },
              { platform: "FACEBOOK", username: "multi_fb" },
            ],
          }),
        ],
        null,
        1,
      ),
    );
    render(<BrandTopCreators fetchTopCreators={fetcher} />);
    const row = within(
      (await screen.findByLabelText("rank 1")).closest("li")!,
    );

    const expected: Array<[string, string]> = [
      ["Open @multi_ig on Instagram", "https://www.instagram.com/multi_ig/"],
      ["Open @multi_tt on TikTok", "https://www.tiktok.com/@multi_tt"],
      ["Open @multi_yt on YouTube", "https://www.youtube.com/@multi_yt"],
      ["Open @multi_fb on Facebook", "https://www.facebook.com/multi_fb"],
    ];
    for (const [name, href] of expected) {
      const anchor = row.getByRole("link", { name });
      expect(anchor).toHaveAttribute("href", href);
      expect(anchor).toHaveAttribute("target", "_blank");
      expect(anchor).toHaveAttribute("rel", "noopener noreferrer");
    }
  });

  it("an unconstructible profile URL renders the chip as a NON-LINK", async () => {
    const fetcher = vi.fn<FetchTopCreators>(async () =>
      pageOf(
        [
          creator("odd", {
            accounts: [
              // Unknown platform — the URL builder returns null.
              {
                platform: "MYSPACE" as unknown as "INSTAGRAM",
                username: "odd_handle",
              },
            ],
          }),
        ],
        null,
        1,
      ),
    );
    render(<BrandTopCreators fetchTopCreators={fetcher} />);
    const row = within(
      (await screen.findByLabelText("rank 1")).closest("li")!,
    );
    // The handle still renders, but as plain text — no anchor in the row.
    expect(row.getByText("@odd_handle")).toBeInTheDocument();
    expect(row.queryAllByRole("link")).toHaveLength(0);
  });
});

describe("BrandTopCreators · range tabs + custom picker", () => {
  it("selecting a range refetches that range and REPLACES the list", async () => {
    const fetcher = vi.fn<FetchTopCreators>(async ({ range }) =>
      pageOf([creator(`${range}-winner`)], null, 1, range),
    );
    render(<BrandTopCreators fetchTopCreators={fetcher} />);
    expect(await screen.findByText("Name all-winner")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Week"));
    await waitFor(() =>
      expect(fetcher).toHaveBeenLastCalledWith(
        expect.objectContaining({ range: "week", offset: 0 }),
      ),
    );
    expect(await screen.findByText("Name week-winner")).toBeInTheDocument();
    expect(screen.queryByText("Name all-winner")).toBeNull();
  });

  it("the Custom tab reveals From/To inputs and only fetches once BOTH dates are set", async () => {
    const fetcher = vi.fn<FetchTopCreators>(async ({ range }) =>
      pageOf([creator(`${range}-1`)], null, 1, range),
    );
    render(<BrandTopCreators fetchTopCreators={fetcher} />);
    await screen.findByText("Name all-1"); // mount load settled

    fireEvent.click(screen.getByText("Custom"));
    expect(
      screen.getByLabelText("Custom range start"),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Custom range start"), {
      target: { value: "2026-01-01" },
    });
    // Start only — still just the mount fetch.
    expect(fetcher).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByLabelText("Custom range end"), {
      target: { value: "2026-01-31" },
    });
    await waitFor(() =>
      expect(fetcher).toHaveBeenLastCalledWith(
        expect.objectContaining({
          range: "custom",
          start: "2026-01-01",
          end: "2026-01-31",
          offset: 0,
        }),
      ),
    );
    expect(await screen.findByText("Name custom-1")).toBeInTheDocument();
  });
});

describe("BrandTopCreators · pagination + errors", () => {
  it('"Next" REPLACES the page via the server cursor with the "X–Y of N" indicator; rank continues; "Prev" steps back', async () => {
    const fetcher = vi.fn<FetchTopCreators>(async ({ offset }) =>
      offset === 0
        ? pageOf([creator("p0")], 1, 2)
        : pageOf([creator("p1")], null, 2),
    );
    render(<BrandTopCreators fetchTopCreators={fetcher} />);
    expect(await screen.findByText("Name p0")).toBeInTheDocument();
    expect(screen.getByLabelText("Top creators page")).toHaveTextContent(
      "1–1 of 2",
    );
    expect(screen.getByText("Prev")).toBeDisabled();

    fireEvent.click(screen.getByText("Next"));
    await waitFor(() =>
      expect(fetcher).toHaveBeenLastCalledWith(
        expect.objectContaining({ offset: 1, range: "all" }),
      ),
    );
    expect(await screen.findByText("Name p1")).toBeInTheDocument();
    // REPLACED, not appended — the unified Prev/Next pager standard.
    expect(screen.queryByText("Name p0")).toBeNull();
    // Rank continues across pages (offset 1 → rank 2).
    expect(screen.getByLabelText("rank 2")).toBeInTheDocument();
    expect(screen.getByLabelText("Top creators page")).toHaveTextContent(
      "2–2 of 2",
    );
    // Cursor exhausted → Next disabled; Prev steps back to page 0.
    expect(screen.getByText("Next")).toBeDisabled();
    fireEvent.click(screen.getByText("Prev"));
    await waitFor(() =>
      expect(fetcher).toHaveBeenLastCalledWith(
        expect.objectContaining({ offset: 0, range: "all" }),
      ),
    );
    expect(await screen.findByText("Name p0")).toBeInTheDocument();
  });

  it("an initial-load failure shows the full-card error and Retry recovers", async () => {
    const fetcher = vi
      .fn<FetchTopCreators>()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(pageOf([creator("recovered")], null, 1));
    render(<BrandTopCreators fetchTopCreators={fetcher} />);
    expect(await screen.findByText("boom")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Retry"));
    expect(await screen.findByText("Name recovered")).toBeInTheDocument();
  });
});
