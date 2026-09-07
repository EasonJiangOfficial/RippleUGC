// @vitest-environment jsdom
/**
 * The "Tracked Accounts" pill list must NOT render every tracked account at
 * once. With dozens of tracked accounts the list floods the Video Inspiration
 * panel, so it collapses to the first VISIBLE_ACCOUNTS (5) pills and hides the
 * rest behind a "Show more" / "Show less" toggle.
 *
 * NEGATIVE test: against the pre-fix component (which mapped over ALL sources)
 * the 6th–8th account pills render immediately, so the initial
 * "queryByText('@acct6') is null" assertion FAILS. It only passes once the
 * list is collapsed.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";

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
// Stub the video card so its own thumbnail fetch doesn't run.
vi.mock("@/components/campaigns/InspirationCard", () => ({
  InspirationCard: () => null,
}));

import { InspirationSection } from "@/components/campaigns/InspirationSection";

// 8 tracked accounts, each already scraped (lastScrapedAt set) with one video,
// so no "Fetching videos…" polling kicks in and the pills render their counts.
const makeSource = (n: number) => ({
  id: `src_${n}`,
  origin: "MANUAL" as const,
  platform: "INSTAGRAM" as const,
  username: `acct${n}`,
  lastScrapedAt: "2026-07-01T00:00:00.000Z",
  scrapeError: null,
  videos: [
    {
      id: `vid_${n}`,
      platformVideoId: `pv_${n}`,
      caption: null,
      thumbnailUrl: null,
      postUrl: `https://example.com/${n}`,
      viewCount: n,
      likeCount: 0,
      commentCount: 0,
      postedAt: "2026-06-30T00:00:00.000Z",
      transcript: null,
    },
  ],
});

const EIGHT_SOURCES = Array.from({ length: 8 }, (_, i) => makeSource(i + 1));

const fetchMock = vi.fn();

// Only inspect account *pills* (rounded-full), not the <option>s in the
// creator-filter <select>, which also contain "@acctN".
function pillUsernames(): string[] {
  return Array.from(document.querySelectorAll("span.text-sm.text-themed"))
    .map((el) => el.textContent || "")
    .filter((t) => t.startsWith("@acct"));
}

beforeEach(() => {
  vi.clearAllMocks();
  global.fetch = fetchMock as unknown as typeof fetch;
  fetchMock.mockImplementation((url: string) => {
    if (url.includes("/api/refresh/tags/assignments")) {
      return Promise.resolve({ ok: true, json: async () => ({ assignments: {} }) });
    }
    if (url === "/api/refresh/tags") {
      return Promise.resolve({ ok: true, json: async () => ({ tags: [] }) });
    }
    if (url.includes("/api/campaigns/camp_1/inspiration")) {
      return Promise.resolve({ ok: true, json: async () => ({ sources: EIGHT_SOURCES }) });
    }
    return Promise.resolve({ ok: false, json: async () => ({}) });
  });
});

describe("InspirationSection — Tracked Accounts collapse", () => {
  it("renders only the first 5 account pills, hiding the rest behind Show more", async () => {
    render(<InspirationSection campaignId="camp_1" />);

    // Wait for the tracked-accounts list to render.
    await waitFor(() => {
      // ⚠️ PROBE CHANGED 2026-08-31. This waited on the "Tracked Creators"
      // heading, which is NOT what this file tests. That heading belongs to
      // the MANUAL sources block; this fixture seeds deal-mate sources, which
      // render under "Same-UGC Deal Creators". The heading only appeared at
      // all because it used to render unconditionally, above an empty-state
      // line - the exact redundancy the owner removed ("remove this subtext
      // on the inspiration card"). Waiting on a real pill tests what the name
      // of this file says it tests, and no longer breaks when an unrelated
      // heading moves.
      expect(pillUsernames().length).toBeGreaterThan(0);
    });

    // Exactly the first 5 pills are shown.
    const shown = pillUsernames();
    expect(shown).toEqual(["@acct1", "@acct2", "@acct3", "@acct4", "@acct5"]);

    // The 6th–8th accounts are NOT rendered as pills yet.
    expect(pillUsernames()).not.toContain("@acct6");
    expect(pillUsernames()).not.toContain("@acct8");

    // The toggle advertises how many are hidden (8 - 5 = 3).
    const toggle = screen.getByRole("button", { name: /show 3 more/i });
    expect(toggle).toBeTruthy();
  });

  it("reveals every account on Show more and re-collapses on Show less", async () => {
    render(<InspirationSection campaignId="camp_1" />);
    await waitFor(() => {
      // ⚠️ PROBE CHANGED 2026-08-31. This waited on the "Tracked Creators"
      // heading, which is NOT what this file tests. That heading belongs to
      // the MANUAL sources block; this fixture seeds deal-mate sources, which
      // render under "Same-UGC Deal Creators". The heading only appeared at
      // all because it used to render unconditionally, above an empty-state
      // line - the exact redundancy the owner removed ("remove this subtext
      // on the inspiration card"). Waiting on a real pill tests what the name
      // of this file says it tests, and no longer breaks when an unrelated
      // heading moves.
      expect(pillUsernames().length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getByRole("button", { name: /show 3 more/i }));

    // Now all 8 pills render, and the toggle flips to "Show less".
    await waitFor(() => {
      expect(pillUsernames()).toHaveLength(8);
    });
    expect(pillUsernames()).toContain("@acct8");
    expect(screen.getByRole("button", { name: /show less/i })).toBeTruthy();
    // "Show 3 more" is gone while expanded.
    expect(screen.queryByRole("button", { name: /show 3 more/i })).toBeNull();

    // Collapsing again drops back to the first 5.
    fireEvent.click(screen.getByRole("button", { name: /show less/i }));
    await waitFor(() => {
      expect(pillUsernames()).toHaveLength(5);
    });
    expect(pillUsernames()).not.toContain("@acct6");
    expect(screen.getByRole("button", { name: /show 3 more/i })).toBeTruthy();
  });

  it("shows NO toggle when there are 5 or fewer tracked accounts", async () => {
    fetchMock.mockImplementation((url: string) => {
      if (url.includes("/api/refresh/tags/assignments")) {
        return Promise.resolve({ ok: true, json: async () => ({ assignments: {} }) });
      }
      if (url === "/api/refresh/tags") {
        return Promise.resolve({ ok: true, json: async () => ({ tags: [] }) });
      }
      if (url.includes("/api/campaigns/camp_1/inspiration")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ sources: EIGHT_SOURCES.slice(0, 4) }),
        });
      }
      return Promise.resolve({ ok: false, json: async () => ({}) });
    });
    render(<InspirationSection campaignId="camp_1" />);
    await waitFor(() => {
      // ⚠️ PROBE CHANGED 2026-08-31. This waited on the "Tracked Creators"
      // heading, which is NOT what this file tests. That heading belongs to
      // the MANUAL sources block; this fixture seeds deal-mate sources, which
      // render under "Same-UGC Deal Creators". The heading only appeared at
      // all because it used to render unconditionally, above an empty-state
      // line - the exact redundancy the owner removed ("remove this subtext
      // on the inspiration card"). Waiting on a real pill tests what the name
      // of this file says it tests, and no longer breaks when an unrelated
      // heading moves.
      expect(pillUsernames().length).toBeGreaterThan(0);
    });
    expect(pillUsernames()).toHaveLength(4);
    expect(screen.queryByRole("button", { name: /show more|show \d+ more|show less/i })).toBeNull();
  });
});
