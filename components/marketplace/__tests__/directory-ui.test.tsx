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
  it("links to the portfolio and shows identity + compact metrics", () => {
    render(<CreatorCard creator={card()} />);
    const link = screen.getByRole("link") as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("/portfolio/jane");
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

  it("renders no Save toggle when onToggleSave is omitted (SSR shell)", () => {
    render(<CreatorCard creator={card()} />);
    expect(screen.queryByRole("button", { name: /shortlist/i })).toBeNull();
  });

  it("renders a Save toggle that reflects the saved state + fires the handler", () => {
    const onToggleSave = vi.fn();
    const { rerender } = render(
      <CreatorCard creator={card()} saved={false} onToggleSave={onToggleSave} />,
    );
    const save = screen.getByRole("button", { name: /save to shortlist/i });
    expect(save.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(save);
    // Clicking an unsaved card requests a save (nextSaved=true) for its slug.
    expect(onToggleSave).toHaveBeenCalledWith("jane", true);

    rerender(
      <CreatorCard creator={card()} saved onToggleSave={onToggleSave} />,
    );
    const remove = screen.getByRole("button", { name: /remove from shortlist/i });
    expect(remove.getAttribute("aria-pressed")).toBe("true");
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
  });
  afterEach(() => vi.unstubAllGlobals());

  it("hydrates from the initial SSR page without RE-fetching the directory on mount", () => {
    render(
      <MarketplaceClient
        initial={result()}
        initialParams={{ q: "", sort: "newest", platform: null }}
      />,
    );
    expect(screen.getByText("Jane Doe")).toBeTruthy();
    // The SSR-provided first page is reused — no directory refetch fires on mount.
    // (A one-off /saved/slugs hydration call IS expected — it seeds the Save toggle.)
    const calls = (fetch as ReturnType<typeof vi.fn>).mock.calls.map(
      (c) => c[0] as string,
    );
    expect(calls.some((u) => u.includes("/api/marketplace/creators"))).toBe(false);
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

  // Regression coverage for the contrast fix: the active pill fills with the
  // themed brand primary (bg-[var(--color-primary)]) — its text MUST derive
  // from the computed --color-primary-foreground var (dark ink on a light
  // brand color, white on a dark one), never a hardcoded text-white that goes
  // unreadable against a light/cream brand color.
  it("colors the active platform pill's text from --color-primary-foreground, not a hardcoded text-white", () => {
    render(
      <MarketplaceClient
        initial={result()}
        initialParams={{ q: "", sort: "newest", platform: "TIKTOK" }}
      />,
    );
    const tiktok = screen.getByRole("button", { name: /tiktok/i });
    expect(tiktok.className).toContain("text-[var(--color-primary-foreground)]");
    expect(tiktok.className).not.toContain("text-white");
  });

  it("renders the All / Saved view tabs", () => {
    render(
      <MarketplaceClient
        initial={result()}
        initialParams={{ q: "", sort: "newest", platform: null }}
      />,
    );
    expect(screen.getByRole("button", { name: "All creators" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Saved" })).toBeTruthy();
  });

  it("switching to the Saved tab fetches the shortlist endpoint", async () => {
    render(
      <MarketplaceClient
        initial={result()}
        initialParams={{ q: "", sort: "newest", platform: null }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Saved" }));
    await vi.waitFor(() => {
      const urls = (fetch as ReturnType<typeof vi.fn>).mock.calls.map(
        (c) => c[0] as string,
      );
      expect(urls.some((u) => u === "/api/marketplace/saved")).toBe(true);
    });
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
    // The filter-change effect drives a directory refetch (separate from the
    // mount-time /saved/slugs hydration call), so assert against the creators URL.
    await vi.waitFor(() => {
      const urls = (fetch as ReturnType<typeof vi.fn>).mock.calls.map(
        (c) => c[0] as string,
      );
      expect(urls.some((u) => u.includes("platform=YOUTUBE"))).toBe(true);
    });
  });
});
