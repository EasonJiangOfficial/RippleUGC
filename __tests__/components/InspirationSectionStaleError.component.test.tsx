// @vitest-environment jsdom
/**
 * Display-layer staleness fix (inspiration-fix B, owner report 2026-07-21):
 * "@jordanlifts0 INSTAGRAM · 189 videos · 3h ago" WITH an error banner from
 * an OLD scrape attempt, despite a LATER successful scrape having already
 * landed server-side (scrapeError cleared atomically with the video upsert —
 * see lib/scrape/refresh-public-creator.ts and
 * lib/popular-creator-sync.ts::syncCreator, both confirmed correct).
 *
 * Root cause is client-side: once a source's scrapeError is set,
 * isCampaignSourceScraping(s) returns false, so the EXISTING 4s
 * scraping-poll (components/campaigns/InspirationSection.tsx) drops that
 * source id from scrapingSourceIds (or never adds it) and never re-fetches
 * it again. A background success — the daily cron, an admin-triggered
 * rescrape, or a Retry click on a DIFFERENT tab — updates the DB row, but an
 * already-open tab has nothing left to trigger a re-fetch. This file covers
 * the two self-healing paths the fix adds: a slow (60s) background re-poll
 * of any currently-errored source, and an immediate re-sync when the tab
 * regains visibility.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act } from "@testing-library/react";

vi.mock("framer-motion", async () => {
  const ReactMod = await import("react");
  return {
    motion: new Proxy(
      {},
      {
        get:
          () =>
          ({ children }: Record<string, unknown>) =>
            ReactMod.createElement("div", {}, children as React.ReactNode),
      },
    ),
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
  };
});

vi.mock("@/components/campaigns/InspirationCard", () => ({
  InspirationCard: () => null,
}));

import { InspirationSection } from "@/components/campaigns/InspirationSection";

const fetchMock = vi.fn();

function makeVideos(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: `v${i}`,
    platformVideoId: `p${i}`,
    caption: null,
    thumbnailUrl: null,
    postUrl: "https://instagram.com/p/x",
    viewCount: 1000,
    likeCount: 10,
    commentCount: 1,
    postedAt: "2026-07-21T00:00:00Z",
    transcript: null,
  }));
}

// Mirrors the owner's exact report: a healthy-looking video count and a
// recent lastScrapedAt, coexisting with a scrapeError from an old attempt.
const STALE_ERRORED_SOURCE = {
  id: "src_jordan",
  origin: "CAMPAIGN",
  platform: "INSTAGRAM",
  username: "jordanlifts0",
  publicCreatorId: "pc_jordan",
  lastScrapedAt: "2026-07-21T03:00:00Z",
  scrapeError:
    "Could not scrape @jordanlifts0. All Instagram methods failed: RapidAPI: returned 0 videos | Web API: 402",
  videos: makeVideos(189),
};

const HEALED_SOURCE = {
  ...STALE_ERRORED_SOURCE,
  scrapeError: null,
  lastScrapedAt: "2026-07-21T06:00:00Z",
};

function installGetInspiration(sources: unknown[]) {
  fetchMock.mockImplementation((url: string) => {
    if (String(url).endsWith("/api/campaigns/c1/inspiration")) {
      return Promise.resolve({ ok: true, json: async () => ({ sources }) });
    }
    return Promise.resolve({ ok: true, json: async () => ({}) });
  });
}

/** Flush the mount-effect's fetch → json → setState microtask chain under fake timers. */
async function flushMount() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

function inspirationCallCount(): number {
  return fetchMock.mock.calls.filter(([url]) =>
    String(url).endsWith("/api/campaigns/c1/inspiration"),
  ).length;
}

describe("InspirationSection — stale scrapeError self-heals in the background", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("re-polls an errored source every 60s and clears the error once the server reports success", async () => {
    installGetInspiration([STALE_ERRORED_SOURCE]);
    render(<InspirationSection campaignId="c1" />);
    await flushMount();

    expect(screen.getByText("Couldn't fetch")).toBeInTheDocument();
    expect(inspirationCallCount()).toBe(1);

    // A background process (daily cron / admin rescrape) fixes the row
    // server-side. Nothing on THIS tab triggered it.
    installGetInspiration([HEALED_SOURCE]);

    // Short of the 60s threshold — must not have re-polled yet.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(screen.getByText("Couldn't fetch")).toBeInTheDocument();
    expect(inspirationCallCount()).toBe(1);

    // Crossing the 60s threshold fires the background re-poll.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });

    expect(screen.queryByText("Couldn't fetch")).toBeNull();
    expect(screen.getAllByText(/189 videos/).length).toBeGreaterThan(0);
    expect(inspirationCallCount()).toBeGreaterThanOrEqual(2);
  });

  it("does not background-poll when nothing has errored (no wasted requests)", async () => {
    installGetInspiration([{ ...HEALED_SOURCE, id: "src_healthy" }]);
    render(<InspirationSection campaignId="c1" />);
    await flushMount();

    const before = inspirationCallCount();
    expect(before).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });

    expect(inspirationCallCount()).toBe(before);
  });

  it("stops the background poll once the error clears (no runaway interval)", async () => {
    installGetInspiration([STALE_ERRORED_SOURCE]);
    render(<InspirationSection campaignId="c1" />);
    await flushMount();

    installGetInspiration([HEALED_SOURCE]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(screen.queryByText("Couldn't fetch")).toBeNull();
    const afterHeal = inspirationCallCount();

    // Nothing errored anymore — further time passing must not add more calls.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(180_000);
    });
    expect(inspirationCallCount()).toBe(afterHeal);
  });

  it("re-syncs immediately when the tab regains visibility, independent of the slow poll", async () => {
    installGetInspiration([STALE_ERRORED_SOURCE]);
    render(<InspirationSection campaignId="c1" />);
    await flushMount();
    expect(screen.getByText("Couldn't fetch")).toBeInTheDocument();

    installGetInspiration([HEALED_SOURCE]);

    Object.defineProperty(document, "visibilityState", {
      value: "visible",
      configurable: true,
    });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.queryByText("Couldn't fetch")).toBeNull();
  });

  it("a source that failed while the tab was hidden drops its spinner and shows Retry on return", async () => {
    const SCRAPING = { ...STALE_ERRORED_SOURCE, scrapeError: null, lastScrapedAt: null, videos: [] };
    installGetInspiration([SCRAPING]);
    render(<InspirationSection campaignId="c1" />);
    await flushMount();
    expect(screen.getByText("Fetching videos…")).toBeInTheDocument();

    // Hidden: the 4 s scraping poll is paused, and the scrape fails meanwhile.
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    installGetInspiration([{ ...SCRAPING, scrapeError: "Account is private", lastScrapedAt: "2026-07-21T06:00:00Z" }]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(inspirationCallCount()).toBe(1);

    // Back: the visibility re-sync alone (no 4 s tick yet) must clear the spinner.
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByText("Fetching videos…")).toBeNull();
    expect(screen.getByText("Couldn't fetch")).toBeInTheDocument();
    expect(screen.getByTitle("Retry fetch")).toBeInTheDocument();
  });

  it("ignores a visibilitychange firing while the tab is being hidden (not visible)", async () => {
    installGetInspiration([STALE_ERRORED_SOURCE]);
    render(<InspirationSection campaignId="c1" />);
    await flushMount();
    const before = inspirationCallCount();

    Object.defineProperty(document, "visibilityState", {
      value: "hidden",
      configurable: true,
    });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(inspirationCallCount()).toBe(before);
  });
});
