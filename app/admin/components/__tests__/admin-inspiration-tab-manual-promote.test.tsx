// @vitest-environment jsdom
/**
 * Admin → Inspiration → Popular Creators — the promote / demote / remove
 * controls.
 *
 * REWRITTEN 2026-07-26 (owner's second ruling that day). This suite used to
 * pin a FOUR-state chip vocabulary built around automatic promotion —
 * "Auto-qualified", "Below bar", "Manual", "Excluded" — plus a "Clear
 * override" button that handed a row back to the >=10k view rule. The owner
 * deleted view-based auto-promotion ("dont auto put creators with over 10k
 * views per vid as a popular creator") and asked for a demote that is NOT a
 * removal ("right now theres an option to just remove them but I want that as
 * an option aswell"). So:
 *
 *   "Auto-qualified" / "Below bar" -> "Popular" / "Not popular"
 *   "Manual"                       -> "Popular" (there is no other way to be)
 *   "Excluded"                     -> "Removed"
 *   "Clear override" (AUTO)        -> "Demote" (DEMOTE)
 *
 * Every assertion below is the successor of one of those, not a relaxation —
 * in particular "an over-the-bar popular creator reads 'Auto-qualified'" is
 * now "an over-the-bar creator that nobody promoted reads 'Not popular'",
 * which is a STRICTER statement about the same fixture.
 *
 * The admin panel is behind auth and is NOT reachable from a local dev server
 * (AppLayout redirects to /login client-side), so this component test plus the
 * `/review/harness/*` screenshots are the rendered verification these states
 * get. It deliberately asserts on what an admin would actually SEE and click.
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
    derivedCampaignKind: null,
    popularRank: 0,
    videoCount: 40,
    lastScrapedAt: null,
    scrapeError: null,
    source: "ADMIN",
    autoActive: true,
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
  // "Popular only" defaults to ON, and several fixtures here are deliberately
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
      if (url.startsWith("/api/admin/inspiration/popular-review")) {
        return jsonResponse({ count: 0, truncated: false, candidates: [] });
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

describe("AdminInspirationTab — curation state is visible", () => {
  it("a creator nobody promoted reads 'Not popular' and shows its top-view count", async () => {
    creatorsPayload = [creator({ isPopular: false, maxVideoViews: 1_989 })];
    renderTab();
    await openPopularCreatorsTab();

    expect(within(row()).getByText("Not popular")).toBeInTheDocument();
    expect(within(row()).getByText(/1,989 top views/)).toBeInTheDocument();
  });

  // The successor to "an over-the-bar popular creator reads 'Auto-qualified'".
  // Same fixture shape, opposite meaning: being over the bar is no longer a
  // reason to be popular, so the chip must not imply it is.
  it("an over-the-bar creator that nobody promoted still reads 'Not popular'", async () => {
    creatorsPayload = [creator({ isPopular: false, maxVideoViews: 42_195 })];
    renderTab();
    await openPopularCreatorsTab();

    expect(within(row()).getByText("Not popular")).toBeInTheDocument();
    expect(within(row()).queryByText("Popular")).toBeNull();
  });

  it("a promoted creator reads 'Popular'", async () => {
    creatorsPayload = [
      creator({ isPopular: true, promotedByAdmin: true, maxVideoViews: 12 }),
    ];
    renderTab();
    await openPopularCreatorsTab();

    expect(within(row()).getByText("Popular")).toBeInTheDocument();
  });

  it("a removed creator reads 'Removed' even though it is far over the bar", async () => {
    creatorsPayload = [
      creator({ isPopular: false, excludedByAdmin: true, maxVideoViews: 999_999 }),
    ];
    renderTab();
    await openPopularCreatorsTab();

    expect(within(row()).getByText("Removed")).toBeInTheDocument();
  });

  it("a promoted but disconnected connected-account row reads 'Paused'", async () => {
    creatorsPayload = [
      creator({
        source: "PLATFORM",
        autoActive: false,
        promotedByAdmin: true,
        isPopular: false,
      }),
    ];
    renderTab();
    await openPopularCreatorsTab();

    expect(within(row()).getByText("Paused")).toBeInTheDocument();
  });
});

describe("AdminInspirationTab — promote", () => {
  it("offers Promote on a non-popular creator and POSTs the PROMOTE override", async () => {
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
      expect(within(row()).getByText("Popular")).toBeInTheDocument();
    });
  });

  it("promoting sends no niche — the control is not gated on one", async () => {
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

  it("a removed creator can still be promoted (the button clears the removal)", async () => {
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
      expect(within(row()).getByText("Popular")).toBeInTheDocument();
    });
  });
});

describe("AdminInspirationTab — Demote and Remove are distinct", () => {
  it("a popular creator offers BOTH Demote and Remove, and no Promote", async () => {
    creatorsPayload = [
      creator({ isPopular: true, promotedByAdmin: true, maxVideoViews: 42_195 }),
    ];
    renderTab();
    await openPopularCreatorsTab();

    expect(
      within(row()).getByRole("button", { name: /^Demote$/i }),
    ).toBeInTheDocument();
    expect(
      within(row()).getByRole("button", { name: /^Remove$/i }),
    ).toBeInTheDocument();
    expect(within(row()).queryByRole("button", { name: /^Promote$/i })).toBeNull();
  });

  it("a non-popular creator offers neither Demote nor Remove", async () => {
    creatorsPayload = [creator({ isPopular: false })];
    renderTab();
    await openPopularCreatorsTab();

    expect(within(row()).queryByRole("button", { name: /^Demote$/i })).toBeNull();
    expect(within(row()).queryByRole("button", { name: /^Remove$/i })).toBeNull();
  });

  // The successor to "offers Clear override ... and POSTs the AUTO override".
  it("Demote POSTs DEMOTE (not EXCLUDE) and re-renders as 'Not popular'", async () => {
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

    fireEvent.click(within(row()).getByRole("button", { name: /^Demote$/i }));

    await waitFor(() => {
      expect(overridePosts).toEqual([
        { creatorId: "creator-1", override: "DEMOTE" },
      ]);
    });
    // NOT "Removed" — that is the whole distinction the owner asked for.
    await waitFor(() => {
      expect(within(row()).getByText("Not popular")).toBeInTheDocument();
    });
    expect(within(row()).queryByText("Removed")).toBeNull();
  });

  it("a demoted creator immediately offers Promote again", async () => {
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

    fireEvent.click(within(row()).getByRole("button", { name: /^Demote$/i }));

    await waitFor(() => {
      expect(
        within(row()).getByRole("button", { name: /^Promote$/i }),
      ).toBeInTheDocument();
    });
  });

  it("Remove confirms first and then re-renders as 'Removed'", async () => {
    creatorsPayload = [
      creator({ isPopular: true, promotedByAdmin: true, maxVideoViews: 42_195 }),
    ];
    // Typed parameter, not `vi.fn(() => true)`: without it TypeScript infers
    // the call tuple as `[]` and `mock.calls[0][0]` is a compile error.
    const confirmSpy = vi.fn((_message?: string) => true);
    vi.stubGlobal("confirm", confirmSpy);
    renderTab();
    await openPopularCreatorsTab();

    fireEvent.click(within(row()).getByRole("button", { name: /^Remove$/i }));

    await waitFor(() => {
      expect(within(row()).getByText("Removed")).toBeInTheDocument();
    });
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    // The confirm has to explain the difference, since that confusion is why
    // Demote exists at all.
    expect(String(confirmSpy.mock.calls[0][0])).toMatch(/Demote/);
  });

  it("cancelling the Remove confirm changes nothing", async () => {
    creatorsPayload = [
      creator({ isPopular: true, promotedByAdmin: true, maxVideoViews: 42_195 }),
    ];
    vi.stubGlobal("confirm", vi.fn(() => false));
    renderTab();
    await openPopularCreatorsTab();

    fireEvent.click(within(row()).getByRole("button", { name: /^Remove$/i }));

    await waitFor(() => {
      expect(within(row()).getByText("Popular")).toBeInTheDocument();
    });
  });

  it("the panel explains Demote vs Remove in words, not just hover text", async () => {
    creatorsPayload = [creator({ isPopular: true, promotedByAdmin: true })];
    renderTab();
    await openPopularCreatorsTab();

    expect(
      screen.getByText(/keeps them in your library/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/never appear in/i)).toBeInTheDocument();
  });
});

describe("AdminInspirationTab — provenance vs community tag", () => {
  it("a connected-account row shows the Connected provenance chip alongside its state", async () => {
    creatorsPayload = [
      creator({
        source: "PLATFORM",
        isPopular: true,
        promotedByAdmin: true,
        maxVideoViews: 25_000,
      }),
    ];
    renderTab();
    await openPopularCreatorsTab();

    expect(within(row()).getByText("Connected")).toBeInTheDocument();
    expect(within(row()).getByText("Popular")).toBeInTheDocument();
  });

  it("an externally-curated (ADMIN) row shows NO provenance chip", async () => {
    creatorsPayload = [
      creator({ source: "ADMIN", isPopular: true, maxVideoViews: 42_195 }),
    ];
    renderTab();
    await openPopularCreatorsTab();

    expect(within(row()).queryByText("Connected")).toBeNull();
  });

  // The owner read this tag as a campaign assignment and it is neither a
  // campaign nor an assignment. The word "Community" has to be on screen.
  it("labels a community programme tag as a Community, not a campaign", async () => {
    creatorsPayload = [
      creator({
        isPopular: true,
        promotedByAdmin: true,
        derivedCampaignName: "Creator Catalyst UGC Program",
        derivedCampaignKind: "COMMUNITY",
      }),
    ];
    renderTab();
    await openPopularCreatorsTab();

    expect(
      within(row()).getByText(/Community:\s*Creator Catalyst UGC Program/),
    ).toBeInTheDocument();
  });

  it("labels a real campaign tag as a Campaign", async () => {
    creatorsPayload = [
      creator({
        isPopular: true,
        promotedByAdmin: true,
        derivedCampaignName: "Phrasly",
        derivedCampaignKind: "CAMPAIGN",
      }),
    ];
    renderTab();
    await openPopularCreatorsTab();

    expect(within(row()).getByText(/Campaign:\s*Phrasly/)).toBeInTheDocument();
  });
});
