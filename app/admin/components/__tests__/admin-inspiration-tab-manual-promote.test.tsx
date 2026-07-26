// @vitest-environment jsdom
/**
 * Admin → Inspiration → Popular Creators — the manual promote/demote control
 * (owner ask 2026-07-26: "Also allow me to just promote someone to popular
 * creator. I just add a button there that overrides the 10k requirement").
 *
 * The admin panel is behind auth and is NOT reachable from a local dev server
 * (AppLayout redirects to /login client-side), so this component test is the
 * only rendered verification these states get. It deliberately asserts on what
 * an admin would actually SEE and click:
 *
 *   - the four popularity states render as four distinguishable chips
 *     (auto-qualified / manual / excluded / below bar)
 *   - a below-bar creator offers "Promote", and clicking it POSTs
 *     { override: "PROMOTE" } and re-renders as "Manual"
 *   - an override in force offers "Clear override"; a row already on the
 *     threshold does not
 *   - a popular creator offers "Remove", a non-popular one does not
 *   - the top-views figure the bar is judged against is on screen
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  screen,
  waitFor,
  fireEvent,
  within,
} from "@testing-library/react";
import { ToastProvider } from "@/lib/toast-context";

import AdminInspirationTab from "@/app/admin/components/AdminInspirationTab";

const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function creator(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "creator-1",
    platform: "INSTAGRAM",
    username: "aahir_hacks",
    displayName: null,
    followerCount: 1000,
    isPopular: false,
    popularNicheId: null,
    popularCampaignId: null,
    derivedNicheId: null,
    derivedCampaignId: null,
    derivedCampaignName: null,
    popularRank: 0,
    videoCount: 40,
    lastScrapedAt: null,
    scrapeError: null,
    source: "ADMIN",
    excludedByAdmin: false,
    promotedByAdmin: false,
    maxVideoViews: 1_989,
    ...overrides,
  };
}

let creatorsPayload: unknown[] = [creator()];
/** Captured POST bodies, so we can assert the override actually sent. */
let overridePosts: Array<Record<string, unknown>> = [];
/** What the POST handler echoes back as the server-resolved state. */
let overrideResponse: Record<string, unknown> = {};

function renderTab() {
  return render(
    <ToastProvider>
      <AdminInspirationTab />
    </ToastProvider>,
  );
}

async function openPopularCreatorsTab() {
  fireEvent.click(screen.getByRole("button", { name: /Popular Creators/i }));
  // "Popular only" defaults to ON, and most fixtures here are deliberately
  // NOT popular (a Promote button only exists on those), so the filter has to
  // come off BEFORE waiting for the row — otherwise the wait races against a
  // row the filter is hiding on purpose.
  await waitFor(() => {
    expect(screen.getByLabelText("Popular only")).toBeInTheDocument();
  });
  fireEvent.click(screen.getByLabelText("Popular only"));
  await waitFor(() => {
    expect(screen.getByText("@aahir_hacks")).toBeInTheDocument();
  });
}

function row(): HTMLElement {
  return screen.getByText("@aahir_hacks").closest(".surface-card") as HTMLElement;
}

beforeEach(() => {
  overridePosts = [];
  overrideResponse = {};
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  fetchMock.mockImplementation(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/admin/niches") {
        return jsonResponse({ niches: [{ id: "niche-1", name: "Fitness" }] });
      }
      if (url === "/api/admin/campaigns") {
        return jsonResponse({ masters: [] });
      }
      if (url.startsWith("/api/admin/inspiration/popular")) {
        if (init?.method === "POST") {
          overridePosts.push(JSON.parse(init.body as string));
          return jsonResponse({ creator: overrideResponse });
        }
        if (init?.method === "DELETE") {
          return jsonResponse({
            creator: {
              id: "creator-1",
              username: "aahir_hacks",
              platform: "INSTAGRAM",
              isPopular: false,
            },
          });
        }
        return jsonResponse({ creators: creatorsPayload });
      }
      throw new Error(`unexpected fetch: ${url} ${init?.method}`);
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AdminInspirationTab — popularity state is visible", () => {
  it("a below-the-bar creator reads 'Below bar' and shows its top-view count", async () => {
    creatorsPayload = [creator({ isPopular: false, maxVideoViews: 1_989 })];
    renderTab();
    await openPopularCreatorsTab();

    expect(within(row()).getByText("Below bar")).toBeInTheDocument();
    expect(within(row()).getByText(/1,989 top views/)).toBeInTheDocument();
  });

  it("an over-the-bar popular creator reads 'Auto-qualified'", async () => {
    creatorsPayload = [creator({ isPopular: true, maxVideoViews: 42_195 })];
    renderTab();
    await openPopularCreatorsTab();

    expect(within(row()).getByText("Auto-qualified")).toBeInTheDocument();
  });

  it("a manually-promoted creator reads 'Manual', not 'Auto-qualified'", async () => {
    creatorsPayload = [
      creator({ isPopular: true, promotedByAdmin: true, maxVideoViews: 12 }),
    ];
    renderTab();
    await openPopularCreatorsTab();

    expect(within(row()).getByText("Manual")).toBeInTheDocument();
    expect(within(row()).queryByText("Auto-qualified")).toBeNull();
  });

  it("an admin-excluded creator reads 'Excluded' even though it is over the bar", async () => {
    creatorsPayload = [
      creator({ isPopular: false, excludedByAdmin: true, maxVideoViews: 999_999 }),
    ];
    renderTab();
    await openPopularCreatorsTab();

    expect(within(row()).getByText("Excluded")).toBeInTheDocument();
  });
});

describe("AdminInspirationTab — manual promote", () => {
  it("offers Promote on a below-bar creator and POSTs the PROMOTE override", async () => {
    creatorsPayload = [creator({ isPopular: false, maxVideoViews: 1_989 })];
    overrideResponse = {
      id: "creator-1",
      isPopular: true,
      promotedByAdmin: true,
      excludedByAdmin: false,
    };
    renderTab();
    await openPopularCreatorsTab();

    fireEvent.click(within(row()).getByRole("button", { name: /Promote/i }));

    await waitFor(() => {
      expect(overridePosts).toEqual([
        { creatorId: "creator-1", override: "PROMOTE" },
      ]);
    });
    // And the row re-renders from the SERVER's resolved state.
    await waitFor(() => {
      expect(within(row()).getByText("Manual")).toBeInTheDocument();
    });
  });

  it("promoting sends no niche — the manual control is not gated on one", async () => {
    creatorsPayload = [creator({ isPopular: false, popularNicheId: null })];
    overrideResponse = {
      id: "creator-1",
      isPopular: true,
      promotedByAdmin: true,
      excludedByAdmin: false,
    };
    renderTab();
    await openPopularCreatorsTab();

    fireEvent.click(within(row()).getByRole("button", { name: /Promote/i }));

    await waitFor(() => expect(overridePosts).toHaveLength(1));
    expect(overridePosts[0]).not.toHaveProperty("popularNicheId");
  });

  it("a creator that is already popular offers Remove, not Promote", async () => {
    creatorsPayload = [creator({ isPopular: true, maxVideoViews: 42_195 })];
    renderTab();
    await openPopularCreatorsTab();

    expect(within(row()).queryByRole("button", { name: /^Promote$/i })).toBeNull();
    expect(within(row()).getByRole("button", { name: /Remove/i })).toBeInTheDocument();
  });

  it("an excluded creator can still be promoted (the button clears the exclusion)", async () => {
    creatorsPayload = [
      creator({ isPopular: false, excludedByAdmin: true, maxVideoViews: 50_000 }),
    ];
    overrideResponse = {
      id: "creator-1",
      isPopular: true,
      promotedByAdmin: true,
      excludedByAdmin: false,
    };
    renderTab();
    await openPopularCreatorsTab();

    fireEvent.click(within(row()).getByRole("button", { name: /Promote/i }));

    await waitFor(() => {
      expect(within(row()).getByText("Manual")).toBeInTheDocument();
    });
  });
});

describe("AdminInspirationTab — hand back to auto", () => {
  // The provenance chip reads "Connected" (not "Auto") specifically so it
  // cannot be confused with the "Auto-qualified" state chip or this button.
  it("a connected-account row shows the Connected provenance chip alongside its state", async () => {
    creatorsPayload = [
      creator({ source: "PLATFORM", isPopular: true, maxVideoViews: 25_000 }),
    ];
    renderTab();
    await openPopularCreatorsTab();

    expect(within(row()).getByText("Connected")).toBeInTheDocument();
    expect(within(row()).getByText("Auto-qualified")).toBeInTheDocument();
  });

  it("an externally-curated (ADMIN) row shows NO provenance chip", async () => {
    creatorsPayload = [
      creator({ source: "ADMIN", isPopular: true, maxVideoViews: 42_195 }),
    ];
    renderTab();
    await openPopularCreatorsTab();

    expect(within(row()).queryByText("Connected")).toBeNull();
  });

  it("offers Clear override while an override is in force and POSTs the AUTO override", async () => {
    creatorsPayload = [
      creator({ isPopular: true, promotedByAdmin: true, maxVideoViews: 12 }),
    ];
    overrideResponse = {
      id: "creator-1",
      isPopular: false,
      promotedByAdmin: false,
      excludedByAdmin: false,
    };
    renderTab();
    await openPopularCreatorsTab();

    fireEvent.click(within(row()).getByRole("button", { name: /Clear override/i }));

    await waitFor(() => {
      expect(overridePosts).toEqual([
        { creatorId: "creator-1", override: "AUTO" },
      ]);
    });
    // 12 views → the threshold demotes it, and the chip says so.
    await waitFor(() => {
      expect(within(row()).getByText("Below bar")).toBeInTheDocument();
    });
  });

  it("does NOT offer Clear override when no override is in force", async () => {
    creatorsPayload = [
      creator({
        isPopular: true,
        promotedByAdmin: false,
        excludedByAdmin: false,
        maxVideoViews: 42_195,
      }),
    ];
    renderTab();
    await openPopularCreatorsTab();

    expect(within(row()).queryByRole("button", { name: /Clear override/i })).toBeNull();
  });

  it("offers Clear override on an excluded creator so the exclusion can be lifted", async () => {
    creatorsPayload = [
      creator({ isPopular: false, excludedByAdmin: true, maxVideoViews: 50_000 }),
    ];
    overrideResponse = {
      id: "creator-1",
      isPopular: true,
      promotedByAdmin: false,
      excludedByAdmin: false,
    };
    renderTab();
    await openPopularCreatorsTab();

    fireEvent.click(within(row()).getByRole("button", { name: /Clear override/i }));

    await waitFor(() => {
      expect(within(row()).getByText("Auto-qualified")).toBeInTheDocument();
    });
  });
});
