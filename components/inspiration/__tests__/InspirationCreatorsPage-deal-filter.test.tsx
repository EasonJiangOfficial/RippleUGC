// @vitest-environment jsdom
/**
 * The Inspiration page's UGC deal filter, in the browser.
 *
 * Owner, 2026-10-28: *"for sorting videos on the inspiration page, allow it to
 * be per UGC deal. Same with the creators section."*
 *
 * Pinned:
 *   - the deal select sits in the sticky bar, BEFORE the niche chips;
 *   - picking a deal clears the niche, picking a niche (or "All") clears the
 *     deal, and under a deal no niche chip reads as selected;
 *   - Trending now, Popular creators and Trending formats ask for
 *     `?campaignId=` and drop the niche; formats then rank the deal's niche;
 *   - Tracked competitors follows the page's deal one way: a pick inside the
 *     panel stays local, and clearing the page filter keeps it there;
 *   - the deal list is fetched ONCE for the page and the panel;
 *   - under View-as there is no select, and nothing is deal-scoped.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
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
          const {
            initial: _i,
            animate: _a,
            exit: _e,
            transition: _t,
            whileTap: _wt,
            whileHover: _wh,
            layoutId: _l,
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

// Panels that are not the subject and that fetch on their own.
vi.mock("@/components/inspiration/AskPanel", () => ({ AskPanel: () => null }));
vi.mock("@/components/inspiration/TranscribeUrlPanel", () => ({
  TranscribeUrlPanel: () => null,
}));
vi.mock("@/components/campaigns/InspirationSection", () => ({
  InspirationSection: ({
    campaignId,
    headerAccessory,
  }: {
    campaignId: string;
    headerAccessory?: React.ReactNode;
  }) => (
    <div data-testid="tracked" data-campaign={campaignId}>
      {headerAccessory}
    </div>
  ),
}));

const { impersonation } = vi.hoisted(() => ({
  impersonation: { readOnly: false, viewingName: null as string | null },
}));
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => impersonation,
}));

import { InspirationCreatorsPage } from "@/components/inspiration/InspirationCreatorsPage";

const DEALS = [
  { id: "deal-a", name: "Phrasly", brand: { orgType: "BRAND" } },
  { id: "deal-b", name: "Gym reels", brand: null },
  {
    id: "deal-community",
    name: "Creator Catalyst UGC Program",
    brand: { orgType: "COMMUNITY" },
  },
];
const NICHES = [
  {
    id: "n-fit",
    name: "Fitness",
    popularCreatorCount: 2,
    trendingFormatCount: 1,
  },
];

let fetchMock: ReturnType<typeof vi.fn>;
const urls = () => fetchMock.mock.calls.map((c) => String(c[0]));

function ok(body: unknown) {
  return { ok: true, json: async () => body } as Response;
}

beforeEach(() => {
  impersonation.readOnly = false;
  fetchMock = vi.fn(async (input: string) => {
    const url = String(input);
    if (url === "/api/user/plan") return ok({ inspirationAvailable: true });
    if (url === "/api/inspiration/niches") return ok({ niches: NICHES });
    if (url === "/api/campaigns?excludeCommunities=1") return ok(DEALS);
    if (url.startsWith("/api/inspiration/trending-formats")) {
      return ok({
        formats: [],
        nicheId: url.includes("campaignId=deal-a") ? "n-deal" : null,
      });
    }
    if (url.startsWith("/api/inspiration/format-rankings")) {
      return ok({ rankings: [] });
    }
    if (url.startsWith("/api/inspiration/trending")) return ok({ items: [] });
    if (url.startsWith("/api/inspiration/popular-creators")) {
      return ok({ creators: [] });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function renderPage() {
  const utils = render(<InspirationCreatorsPage />);
  await screen.findByRole("tab", { name: /Fitness/ });
  await screen.findByTestId("tracked");
  return utils;
}

const dealSelect = () =>
  screen.getByRole("combobox", {
    name: "Filter by UGC deal",
  }) as HTMLSelectElement;

describe("Inspiration page — UGC deal filter", () => {
  it("puts the deal select in the sticky bar, before the niche chips, without the community program", async () => {
    await renderPage();
    const select = dealSelect();
    const bar = select.closest(".sticky") as HTMLElement;
    expect(bar).not.toBeNull();
    const chips = within(bar).getByRole("tablist", { name: "Niche" });
    expect(
      select.compareDocumentPosition(chips) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const labels = Array.from(select.options).map((o) => o.textContent);
    expect(labels).toEqual(["All UGC deals", "Phrasly", "Gym reels"]);
  });

  it("fetches the deal list once for the page and the Tracked competitors picker", async () => {
    await renderPage();
    expect(
      urls().filter((u) => u === "/api/campaigns?excludeCommunities=1"),
    ).toHaveLength(1);
  });

  it("a deal scopes trending, popular creators and formats, and the formats rank the deal's niche", async () => {
    await renderPage();
    fetchMock.mockClear();
    fireEvent.change(dealSelect(), { target: { value: "deal-a" } });

    await waitFor(() =>
      expect(urls()).toContain(
        "/api/inspiration/format-rankings?nicheId=n-deal",
      ),
    );
    expect(urls()).toContain(
      "/api/inspiration/trending?campaignId=deal-a&recencyDays=7",
    );
    expect(urls()).toContain(
      "/api/inspiration/popular-creators?campaignId=deal-a",
    );
    expect(urls()).toContain(
      "/api/inspiration/trending-formats?campaignId=deal-a",
    );
    // The empty states name the deal.
    expect(
      await screen.findByText("No creators picked for Phrasly yet"),
    ).toBeTruthy();
    expect(
      screen.getByText("No popular-creator trends in Phrasly yet"),
    ).toBeTruthy();
    expect(screen.getByText("No format playbook for Phrasly yet")).toBeTruthy();
  });

  it("picking a deal clears the niche, and no niche chip reads as selected", async () => {
    await renderPage();
    fireEvent.click(screen.getByRole("tab", { name: /Fitness/ }));
    await waitFor(() =>
      expect(
        screen
          .getByRole("tab", { name: /Fitness/ })
          .getAttribute("aria-selected"),
      ).toBe("true"),
    );

    fireEvent.change(dealSelect(), { target: { value: "deal-b" } });
    await waitFor(() => expect(dealSelect().value).toBe("deal-b"));
    const chips = screen.getByRole("tablist", { name: "Niche" });
    for (const tab of within(chips).getAllByRole("tab")) {
      expect(tab.getAttribute("aria-selected")).toBe("false");
    }
  });

  it("picking a niche clears the deal, and so does All", async () => {
    await renderPage();
    fireEvent.change(dealSelect(), { target: { value: "deal-a" } });
    await waitFor(() => expect(dealSelect().value).toBe("deal-a"));

    fetchMock.mockClear();
    fireEvent.click(screen.getByRole("tab", { name: /Fitness/ }));
    await waitFor(() => expect(dealSelect().value).toBe(""));
    await waitFor(() =>
      expect(urls()).toContain(
        "/api/inspiration/popular-creators?nicheId=n-fit",
      ),
    );
    expect(urls().some((u) => u.includes("campaignId="))).toBe(false);

    fireEvent.change(dealSelect(), { target: { value: "deal-a" } });
    await waitFor(() => expect(dealSelect().value).toBe("deal-a"));
    const nicheBar = screen.getByRole("tablist", { name: "Niche" });
    fireEvent.click(within(nicheBar).getByRole("tab", { name: "All" }));
    await waitFor(() => expect(dealSelect().value).toBe(""));
    expect(
      within(nicheBar)
        .getByRole("tab", { name: "All" })
        .getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("Tracked competitors follows the page's deal; a pick inside it stays local", async () => {
    await renderPage();
    const tracked = () =>
      screen.getByTestId("tracked").getAttribute("data-campaign");
    expect(tracked()).toBe("deal-a");

    fireEvent.change(dealSelect(), { target: { value: "deal-b" } });
    await waitFor(() => expect(tracked()).toBe("deal-b"));

    // A pick inside the panel does not move the page filter.
    fireEvent.change(screen.getByLabelText("Choose UGC deal"), {
      target: { value: "deal-a" },
    });
    await waitFor(() => expect(tracked()).toBe("deal-a"));
    expect(dealSelect().value).toBe("deal-b");

    // Clearing the page filter keeps the panel where it is.
    fireEvent.change(dealSelect(), { target: { value: "" } });
    await waitFor(() => expect(dealSelect().value).toBe(""));
    expect(tracked()).toBe("deal-a");
  });

  it("under View-as there is no deal select and nothing is deal-scoped", async () => {
    impersonation.readOnly = true;
    await renderPage();
    expect(
      screen.queryByRole("combobox", { name: "Filter by UGC deal" }),
    ).toBeNull();
    // The niche bar itself stays.
    expect(screen.getByRole("tablist", { name: "Niche" })).toBeTruthy();
    expect(urls().some((u) => u.includes("campaignId="))).toBe(false);
  });
});

describe("Inspiration page — UGC deal filter, late answers and empty states", () => {
  it("under a deal the empty states are the title alone, without the niche copy", async () => {
    await renderPage();
    // No deal: the niche copy is there.
    expect(
      await screen.findByText(
        /Our team curates standout creators niche by niche/,
      ),
    ).toBeTruthy();

    fireEvent.change(dealSelect(), { target: { value: "deal-b" } });
    expect(
      await screen.findByText("No creators picked for Gym reels yet"),
    ).toBeTruthy();
    expect(
      await screen.findByText("No format playbook for Gym reels yet"),
    ).toBeTruthy();
    expect(
      await screen.findByText("No popular-creator trends in Gym reels yet"),
    ).toBeTruthy();
    expect(screen.queryByText(/niche by niche/)).toBeNull();
    expect(
      screen.queryByText(/Trending only shows videos from popular creators/),
    ).toBeNull();
  });

  it("an older deal's slow answers never overwrite the newer deal, and its chained rankings never fire", async () => {
    await renderPage();

    // Every deal-a request hangs until released; deal-b answers at once.
    const release: Array<() => void> = [];
    const base = fetchMock.getMockImplementation() as (
      input: string,
    ) => Promise<Response>;
    fetchMock.mockImplementation(async (input: string) => {
      const url = String(input);
      if (!url.includes("campaignId=deal-a")) return base(input);
      await new Promise<void>((resolve) => release.push(resolve));
      if (url.startsWith("/api/inspiration/trending-formats")) {
        return ok({ formats: [], nicheId: "n-deal" });
      }
      // Were this answer applied, the section would show its error strip.
      return { ok: false, json: async () => ({}) } as Response;
    });

    fireEvent.change(dealSelect(), { target: { value: "deal-a" } });
    await waitFor(() => expect(release).toHaveLength(3));
    fireEvent.change(dealSelect(), { target: { value: "deal-b" } });
    expect(
      await screen.findByText("No creators picked for Gym reels yet"),
    ).toBeTruthy();
    expect(
      await screen.findByText("No format playbook for Gym reels yet"),
    ).toBeTruthy();
    expect(
      await screen.findByText("No popular-creator trends in Gym reels yet"),
    ).toBeTruthy();

    fetchMock.mockClear();
    release.forEach((r) => r());
    // Let the released answers settle.
    await new Promise((r) => setTimeout(r, 20));

    expect(screen.queryByText("Failed to load popular creators")).toBeNull();
    expect(screen.queryByText("Failed to load the trending feed")).toBeNull();
    expect(
      screen.getByText("No creators picked for Gym reels yet"),
    ).toBeTruthy();
    expect(
      screen.getByText("No format playbook for Gym reels yet"),
    ).toBeTruthy();
    expect(
      screen.getByText("No popular-creator trends in Gym reels yet"),
    ).toBeTruthy();
    // deal-a's formats answer named n-deal; its rankings must not be asked for.
    expect(urls()).not.toContain(
      "/api/inspiration/format-rankings?nicheId=n-deal",
    );
  });
});
