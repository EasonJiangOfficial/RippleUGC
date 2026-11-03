// @vitest-environment jsdom
/**
 * PopularCreatorsSection — pagination, search, and sort.
 *
 * Owner follow-up (2026-07-26): manual promotion + auto-reconcile (#1090)
 * took the popular-creator count from 43 to 164 — the old 10/page pager
 * turned into 17 pages of clicking with no way to jump to a specific
 * creator. Fixed by bumping PAGE_SIZE to 24 and adding a search box + sort
 * dropdown (lib/inspiration/popular-creator-sort.ts) once there's more than
 * one page to dig through — same idiom as the admin "All creators" hub
 * (creator-hub.ts / AllCreatorsSection.tsx) and the existing
 * TrendingFormatsSection Prev/Next pager.
 *
 * Pinned:
 *  - Empty state (no creators picked for this niche / at all).
 *  - Single-page case (≤ PAGE_SIZE): no pager, no search/sort toolbar.
 *  - Many-page case (> PAGE_SIZE): pager caps the first page, Prev/Next
 *    re-slice client-side (no refetch), search filters + resets to page 1,
 *    sort re-orders + resets to page 1, a query with no matches shows its
 *    own empty state, and changing niche clears the search and resets
 *    paging.
 *
 * Follows the synchronous-assertion discipline documented in
 * TrendingFormatsSection.test.tsx's file header: a Prev/Next/search/sort
 * interaction here involves no fetch and no timer, so the resulting state
 * update is flushed by the time `fireEvent` returns — asserting via a plain
 * `getBy*`/`queryBy*` rather than `findBy*`/`waitFor` avoids depending on a
 * real-clock timeout for what is actually a synchronous update.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { pickOption } from "@/__tests__/helpers/select-field";

// Cached per-tag passthrough — GlassCard/EmptyState use framer-motion, and an
// uncached Proxy mock would hand out a NEW component identity every render,
// remounting the card subtree (and its thumbnail state) on every page nav.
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

/** Zero-padded id so substring search queries are unambiguous (e.g. "07" matches exactly one). */
function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function makeCreator(
  n: number,
  overrides: Partial<PopularCreatorCardData> = {},
): PopularCreatorCardData {
  const id = pad(n);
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
    ...overrides,
  };
}

function mockFetch(creators: PopularCreatorCardData[]) {
  return vi.fn(async (url: string) => {
    if (url.startsWith("/api/inspiration/popular-creators")) {
      return { ok: true, json: async () => ({ creators }) } as Response;
    }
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

describe("PopularCreatorsSection · empty state", () => {
  it("shows the generic empty state when no niche is selected and there are no creators", async () => {
    vi.stubGlobal("fetch", mockFetch([]));
    render(<PopularCreatorsSection {...defaultProps} />);

    expect(await screen.findByText("No creators picked yet")).toBeInTheDocument();
  });

  it("shows a niche-specific empty state title when a niche is selected", async () => {
    vi.stubGlobal("fetch", mockFetch([]));
    render(
      <PopularCreatorsSection
        selectedNiche="niche-1"
        selectedNicheName="Fitness"
      />,
    );

    expect(
      await screen.findByText("No creators picked for Fitness yet"),
    ).toBeInTheDocument();
  });
});

describe("PopularCreatorsSection · single-page case (≤ PAGE_SIZE)", () => {
  it("renders every creator on one page with no pager and no search/sort toolbar", async () => {
    const creators = Array.from({ length: 5 }, (_, i) => makeCreator(i));
    vi.stubGlobal("fetch", mockFetch(creators));
    render(<PopularCreatorsSection {...defaultProps} />);

    await screen.findByText("Creator 00");
    expect(screen.getByText("Creator 04")).toBeInTheDocument();
    expect(screen.queryByLabelText("Previous page")).toBeNull();
    expect(screen.queryByLabelText("Next page")).toBeNull();
    expect(
      screen.queryByPlaceholderText("Search by handle or name…"),
    ).toBeNull();
    expect(screen.queryByText("Sort")).toBeNull();
  });
});

describe("PopularCreatorsSection · many-page case (> PAGE_SIZE)", () => {
  it("caps the first page at 9 and shows a Page 1 of N pager", async () => {
    const creators = Array.from({ length: 50 }, (_, i) => makeCreator(i));
    vi.stubGlobal("fetch", mockFetch(creators));
    render(<PopularCreatorsSection {...defaultProps} />);

    await screen.findByText("Creator 00");
    expect(screen.getByText("Creator 08")).toBeInTheDocument();
    expect(screen.queryByText("Creator 09")).toBeNull();
    expect(screen.queryByText("Creator 49")).toBeNull();
    expect(screen.getByText("Page 1 of 6")).toBeInTheDocument();
    expect(screen.getByLabelText("Previous page")).toBeDisabled();
    expect(screen.getByLabelText("Next page")).toBeEnabled();
  });

  it('"Next" reveals the next page WITHOUT another fetch', async () => {
    const creators = Array.from({ length: 50 }, (_, i) => makeCreator(i));
    const fetcher = mockFetch(creators);
    vi.stubGlobal("fetch", fetcher);
    render(<PopularCreatorsSection {...defaultProps} />);

    await screen.findByText("Creator 00");
    const fetchCallsBefore = fetcher.mock.calls.length;

    fireEvent.click(screen.getByLabelText("Next page"));

    expect(screen.getByText("Creator 09")).toBeInTheDocument();
    expect(screen.getByText("Creator 17")).toBeInTheDocument();
    expect(screen.queryByText("Creator 00")).toBeNull();
    expect(screen.getByText("Page 2 of 6")).toBeInTheDocument();
    expect(fetcher.mock.calls.length).toBe(fetchCallsBefore);
  });

  it('a final partial page disables "Next" and "Prev" steps back', async () => {
    const creators = Array.from({ length: 50 }, (_, i) => makeCreator(i));
    vi.stubGlobal("fetch", mockFetch(creators));
    render(<PopularCreatorsSection {...defaultProps} />);

    await screen.findByText("Creator 00");
    // 50 creators at 9/page is 5 full pages plus a 5-card tail.
    for (let i = 0; i < 5; i += 1) {
      fireEvent.click(screen.getByLabelText("Next page"));
    }

    expect(screen.getByText("Creator 45")).toBeInTheDocument();
    expect(screen.getByText("Creator 49")).toBeInTheDocument();
    expect(screen.getByText("Page 6 of 6")).toBeInTheDocument();
    expect(screen.getByLabelText("Next page")).toBeDisabled();

    fireEvent.click(screen.getByLabelText("Previous page"));
    expect(screen.getByText("Creator 36")).toBeInTheDocument();
    expect(screen.getByText("Page 5 of 6")).toBeInTheDocument();
  });

  it("search filters across the full list and resets to page 1", async () => {
    const creators = Array.from({ length: 50 }, (_, i) => makeCreator(i));
    vi.stubGlobal("fetch", mockFetch(creators));
    render(<PopularCreatorsSection {...defaultProps} />);

    await screen.findByText("Creator 00");
    fireEvent.click(screen.getByLabelText("Next page"));
    screen.getByText("Creator 09");

    fireEvent.change(
      screen.getByPlaceholderText("Search by handle or name…"),
      { target: { value: "creator-07" } },
    );

    expect(screen.getByText("Creator 07")).toBeInTheDocument();
    expect(screen.queryByText("Creator 00")).toBeNull();
    expect(screen.queryByText("Creator 09")).toBeNull();
    // A single match fits on one page — the pager disappears entirely.
    expect(screen.queryByLabelText("Next page")).toBeNull();
  });

  it("a query matching nothing shows the no-match empty state, not the curator empty state", async () => {
    const creators = Array.from({ length: 50 }, (_, i) => makeCreator(i));
    vi.stubGlobal("fetch", mockFetch(creators));
    render(<PopularCreatorsSection {...defaultProps} />);

    await screen.findByText("Creator 00");
    fireEvent.change(
      screen.getByPlaceholderText("Search by handle or name…"),
      { target: { value: "zzz-nomatch" } },
    );

    expect(
      screen.getByText("No creators match “zzz-nomatch”"),
    ).toBeInTheDocument();
    expect(screen.queryByText("No creators picked yet")).toBeNull();
  });

  it("sorting by 'Most followers' re-orders the page and resets to page 1", async () => {
    // Insertion order (the "viral" default) is 00, 01, 02, ... — give the
    // LAST creator in insertion order the highest follower count so a
    // follower-count sort visibly reorders the first page.
    const creators = Array.from({ length: 30 }, (_, i) =>
      makeCreator(i, { followerCount: i === 29 ? 999_999 : 100 + i }),
    );
    vi.stubGlobal("fetch", mockFetch(creators));
    render(<PopularCreatorsSection {...defaultProps} />);

    await screen.findByText("Creator 00");
    fireEvent.click(screen.getByLabelText("Next page"));
    screen.getByText("Creator 09");
    expect(screen.getByText("Page 2 of 4")).toBeInTheDocument();

    await pickOption(screen.getByLabelText("Sort"), "Most followers");

    // Re-sorted by followers desc → creator 29 (999,999 followers) is now
    // first, and the page reset back to 1.
    expect(screen.getByText("Creator 29")).toBeInTheDocument();
    expect(screen.getByText("Page 1 of 4")).toBeInTheDocument();
  });

  it("sorting by handle (A–Z) is alphabetical by username", async () => {
    const creators = [
      makeCreator(9, { username: "zeta", displayName: "Zeta" }),
      makeCreator(1, { username: "alpha", displayName: "Alpha" }),
      makeCreator(5, { username: "mid", displayName: "Mid" }),
      ...Array.from({ length: 25 }, (_, i) => makeCreator(i + 20)),
    ];
    vi.stubGlobal("fetch", mockFetch(creators));
    render(<PopularCreatorsSection {...defaultProps} />);

    await screen.findByText("Zeta");
    await pickOption(screen.getByLabelText("Sort"), "Handle (A–Z)");

    // Alphabetical by @handle: "alpha" < "creator-2x" < "mid" < "zeta" — page
    // 1 (first 9 of 28) holds alpha + the start of the "creator-2x" run, but
    // NOT "mid"/"zeta", which now sort to the very end.
    expect(screen.getByText("Alpha")).toBeInTheDocument();
    expect(screen.getByText("Creator 20")).toBeInTheDocument();
    expect(screen.queryByText("Mid")).toBeNull();
    expect(screen.queryByText("Zeta")).toBeNull();
  });

  it("changing the selected niche clears the search and resets to page 1", async () => {
    const nicheA = Array.from({ length: 30 }, (_, i) => makeCreator(i));
    const nicheB = Array.from({ length: 30 }, (_, i) =>
      makeCreator(i, { username: `b-creator-${pad(i)}`, displayName: `B Creator ${pad(i)}` }),
    );
    const fetcher = vi.fn(async (url: string) => {
      if (url.startsWith("/api/inspiration/popular-creators")) {
        const creators = url.includes("nicheId=niche-b") ? nicheB : nicheA;
        return { ok: true, json: async () => ({ creators }) } as Response;
      }
      return { ok: true, json: async () => ({}) } as Response;
    });
    vi.stubGlobal("fetch", fetcher);

    const { rerender } = render(<PopularCreatorsSection {...defaultProps} />);
    await screen.findByText("Creator 00");
    fireEvent.click(screen.getByLabelText("Next page"));
    screen.getByText("Creator 09");
    fireEvent.change(
      screen.getByPlaceholderText("Search by handle or name…"),
      { target: { value: "creator-05" } },
    );
    expect(screen.getByText("Creator 05")).toBeInTheDocument();

    rerender(
      <PopularCreatorsSection
        selectedNiche="niche-b"
        selectedNicheName="Niche B"
      />,
    );

    // Genuinely async: the rerender kicks off a real fetch for niche-b.
    expect(await screen.findByText("B Creator 00")).toBeInTheDocument();
    // The search box cleared — nothing from the stale "creator-05" query
    // leaked into the new niche's list.
    expect(
      (screen.getByPlaceholderText(
        "Search by handle or name…",
      ) as HTMLInputElement).value,
    ).toBe("");
  });
});
