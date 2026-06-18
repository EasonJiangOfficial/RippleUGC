// @vitest-environment jsdom
/**
 * Render coverage for the public directory UI: CreatorCard (the grid unit) and
 * MarketplaceClient (the interactive island — initial hydration, controls,
 * empty states). Network is stubbed; the SSR-provided first page renders without
 * a fetch on mount.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { CreatorCard } from "@/components/marketplace/CreatorCard";
import { MarketplaceClient } from "@/components/marketplace/MarketplaceClient";
import type {
  MarketplaceDirectoryCard,
  MarketplaceDirectoryResult,
} from "@/lib/marketplace/types";

afterEach(cleanup);

function card(over: Partial<MarketplaceDirectoryCard> = {}): MarketplaceDirectoryCard {
  return {
    slug: "jane",
    displayName: "Jane Doe",
    headline: "Beauty UGC",
    avatarUrl: null,
    tags: ["beauty", "skincare", "lifestyle", "extra"],
    totalViews: 1_200_000,
    followers: 50_000,
    videoCount: 42,
    platforms: ["INSTAGRAM", "TIKTOK"],
    ...over,
  };
}

function result(over: Partial<MarketplaceDirectoryResult> = {}): MarketplaceDirectoryResult {
  return { creators: [card()], total: 1, page: 1, limit: 24, ...over };
}

describe("CreatorCard", () => {
  it("links to the profile and shows identity + compact metrics", () => {
    render(<CreatorCard creator={card()} />);
    const link = screen.getByRole("link") as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("/creators/jane");
    expect(screen.getByText("Jane Doe")).toBeTruthy();
    expect(screen.getByText("Beauty UGC")).toBeTruthy();
    expect(screen.getByText(/1\.2M/)).toBeTruthy();
  });

  it("caps tags at 3", () => {
    render(<CreatorCard creator={card()} />);
    expect(screen.getByText("beauty")).toBeTruthy();
    expect(screen.getByText("skincare")).toBeTruthy();
    expect(screen.getByText("lifestyle")).toBeTruthy();
    expect(screen.queryByText("extra")).toBeNull();
  });

  it("falls back to initials with no avatar", () => {
    render(<CreatorCard creator={card({ avatarUrl: null })} />);
    expect(screen.getByText("JD")).toBeTruthy();
  });
});

describe("MarketplaceClient", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({ ok: true, json: () => Promise.resolve(result()) } as Response),
      ),
    );
    // jsdom has no history navigation target; replaceState is a no-op shim.
    if (!window.history.replaceState) {
      // @ts-expect-error test shim
      window.history.replaceState = () => {};
    }
  });
  afterEach(() => vi.unstubAllGlobals());

  it("hydrates from the initial SSR page without fetching on mount", () => {
    render(
      <MarketplaceClient
        initial={result()}
        initialParams={{ q: "", sort: "newest", platform: null }}
      />,
    );
    expect(screen.getByText("Jane Doe")).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("renders the search box, sort select, and platform pills", () => {
    render(
      <MarketplaceClient
        initial={result()}
        initialParams={{ q: "", sort: "newest", platform: null }}
      />,
    );
    expect(screen.getByLabelText("Search creators")).toBeTruthy();
    expect(screen.getByLabelText("Sort creators")).toBeTruthy();
    expect(screen.getByRole("button", { name: "All platforms" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /instagram/i })).toBeTruthy();
  });

  it("marks the active platform pill via aria-pressed", () => {
    render(
      <MarketplaceClient
        initial={result()}
        initialParams={{ q: "", sort: "newest", platform: "TIKTOK" }}
      />,
    );
    const tiktok = screen.getByRole("button", { name: /tiktok/i });
    expect(tiktok.getAttribute("aria-pressed")).toBe("true");
    expect(
      screen.getByRole("button", { name: "All platforms" }).getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("shows the empty state when there are no creators", () => {
    render(
      <MarketplaceClient
        initial={result({ creators: [], total: 0 })}
        initialParams={{ q: "", sort: "newest", platform: null }}
      />,
    );
    expect(screen.getByText(/No creators are listed yet/)).toBeTruthy();
  });

  it("fetches when a platform filter is toggled", async () => {
    render(
      <MarketplaceClient
        initial={result()}
        initialParams={{ q: "", sort: "newest", platform: null }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /youtube/i }));
    // The filter-change effect drives a refetch.
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    const calledUrl = (fetch as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;
    expect(calledUrl).toContain("platform=YOUTUBE");
  });
});
