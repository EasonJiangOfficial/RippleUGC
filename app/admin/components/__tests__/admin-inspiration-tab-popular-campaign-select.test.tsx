// @vitest-environment jsdom
/**
 * Admin → Inspiration → Popular Creators — "Assign to campaign…" persistence
 * (bug: assigning showed a success toast but the campaign <select> reset to
 * the placeholder immediately, because no campaign binding was ever
 * persisted or displayed). Verifies the fixed contract:
 *
 *   - a persisted popularCampaignId from the list payload renders the
 *     matching campaign selected on first load (not the placeholder)
 *   - selecting a campaign shows that campaign selected once the PATCH
 *     resolves (survives the busyId-driven re-render)
 *   - a stored campaign that isn't in the loaded joinable-master-campaign
 *     options coerces to the placeholder
 *   - changing the niche manually resets the campaign select back to the
 *     placeholder (a hand-picked niche has no campaign backing it)
 *
 * No AdminInspirationTab test file existed before this one.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import { ToastProvider } from "@/lib/toast-context";

import AdminInspirationTab from "@/app/admin/components/AdminInspirationTab";

const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const CAMPAIGNS = {
  masters: [
    {
      id: "camp-fit",
      name: "Fitness Push",
      isJoinable: true,
      niche: { id: "niche-fitness", name: "Fitness" },
    },
    {
      id: "camp-food",
      name: "Food Drop",
      isJoinable: true,
      niche: { id: "niche-food", name: "Food" },
    },
  ],
};

function baseCreator(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "creator-1",
    platform: "INSTAGRAM",
    username: "testcreator",
    displayName: null,
    followerCount: 1000,
    isPopular: true,
    popularNicheId: "niche-fitness",
    popularCampaignId: null,
    derivedNicheId: null,
    derivedCampaignId: null,
    derivedCampaignName: null,
    popularRank: 0,
    videoCount: 5,
    lastScrapedAt: null,
    scrapeError: null,
    // Popularity-state fields the list endpoint always returns (added
    // 2026-07-26 with the manual promote/demote control). The row renders a
    // state chip from them, so they are not optional in the payload.
    source: "ADMIN",
    autoActive: true,
    excludedByAdmin: false,
    promotedByAdmin: true,
    derivedCampaignKind: null,
    maxVideoViews: 25_000,
    ...overrides,
  };
}

let creatorsPayload: unknown[] = [baseCreator()];

function renderTab() {
  return render(
    <ToastProvider>
      <AdminInspirationTab />
    </ToastProvider>,
  );
}

async function openPopularCreatorsTab() {
  fireEvent.click(screen.getByRole("button", { name: /Popular Creators/i }));
  await waitFor(() => {
    expect(screen.getByText("@testcreator")).toBeInTheDocument();
  });
}

/** Scope to the creator row's two <select>s: [0] campaign-assign, [1] niche. */
function rowSelects(): HTMLSelectElement[] {
  const row = screen.getByText("@testcreator").closest(".surface-card");
  if (!row) throw new Error("creator row not found");
  return within(row as HTMLElement).getAllByRole("combobox") as HTMLSelectElement[];
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/admin/niches") {
      return jsonResponse({
        niches: [
          { id: "niche-fitness", name: "Fitness" },
          { id: "niche-food", name: "Food" },
        ],
      });
    }
    if (url.startsWith("/api/admin/inspiration/popular-review")) {
      return jsonResponse({ count: 0, truncated: false, candidates: [] });
    }
    if (url.startsWith("/api/admin/inspiration/popular?") || url === "/api/admin/inspiration/popular") {
      return jsonResponse({ creators: creatorsPayload });
    }
    if (url === "/api/admin/campaigns") {
      return jsonResponse(CAMPAIGNS);
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AdminInspirationTab — Popular Creators campaign select persistence", () => {
  it("renders the placeholder (not a campaign) when the creator has no persisted assignment", async () => {
    creatorsPayload = [baseCreator({ popularCampaignId: null })];
    renderTab();
    await openPopularCreatorsTab();

    const [campaignSelect] = rowSelects();
    expect(campaignSelect.value).toBe("");
  });

  it("initial render shows a persisted popularCampaignId from the list payload", async () => {
    creatorsPayload = [baseCreator({ popularCampaignId: "camp-food" })];
    renderTab();
    await openPopularCreatorsTab();

    const [campaignSelect] = rowSelects();
    expect(campaignSelect.value).toBe("camp-food");
  });

  it("a stored campaign missing from the loaded options renders the placeholder", async () => {
    creatorsPayload = [baseCreator({ popularCampaignId: "camp-retired" })];
    renderTab();
    await openPopularCreatorsTab();

    const [campaignSelect] = rowSelects();
    expect(campaignSelect.value).toBe("");
  });

  it("selecting a campaign shows that campaign (not the placeholder) once the PATCH resolves", async () => {
    creatorsPayload = [baseCreator({ popularCampaignId: null })];
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/admin/niches") {
        return jsonResponse({
          niches: [
            { id: "niche-fitness", name: "Fitness" },
            { id: "niche-food", name: "Food" },
          ],
        });
      }
      if (url.startsWith("/api/admin/inspiration/popular-review")) {
        return jsonResponse({ count: 0, truncated: false, candidates: [] });
      }
      if (url === "/api/admin/inspiration/popular" && (!init || init.method === undefined)) {
        return jsonResponse({ creators: creatorsPayload });
      }
      if (url === "/api/admin/campaigns") {
        return jsonResponse(CAMPAIGNS);
      }
      if (url === "/api/admin/inspiration/popular" && init?.method === "PATCH") {
        const body = JSON.parse(init.body as string);
        expect(body).toMatchObject({
          creatorId: "creator-1",
          isPopular: true,
          campaignId: "camp-food",
        });
        return jsonResponse({
          creator: {
            id: "creator-1",
            isPopular: true,
            popularNicheId: "niche-food",
            popularCampaignId: "camp-food",
            popularRank: 0,
          },
        });
      }
      throw new Error(`unexpected fetch: ${url} ${init?.method}`);
    });

    renderTab();
    await openPopularCreatorsTab();

    const [campaignSelect] = rowSelects();
    expect(campaignSelect.value).toBe("");

    fireEvent.change(campaignSelect, { target: { value: "camp-food" } });

    await waitFor(() => {
      expect(rowSelects()[0].value).toBe("camp-food");
    });
  });

  // REWRITTEN 2026-07-26. This used to assert the niche pick made NO API call
  // ("local-only per the existing 'pick niche before checking the box'
  // flow"). That flow is gone with the checkbox: a niche pick on a popular row
  // now PERSISTS immediately, which is strictly better — the old behaviour
  // silently discarded the pick if you never ticked the box afterwards. The
  // campaign-clearing half of the assertion is unchanged.
  it("changing the niche manually persists it and resets the campaign select", async () => {
    creatorsPayload = [baseCreator({ popularCampaignId: "camp-fit" })];
    const patchBodies: unknown[] = [];
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/admin/niches") {
        return jsonResponse({
          niches: [
            { id: "niche-fitness", name: "Fitness" },
            { id: "niche-food", name: "Food" },
          ],
        });
      }
      if (url.startsWith("/api/admin/inspiration/popular-review")) {
        return jsonResponse({ count: 0, truncated: false, candidates: [] });
      }
      if (url === "/api/admin/campaigns") {
        return jsonResponse(CAMPAIGNS);
      }
      if (url === "/api/admin/inspiration/popular" && init?.method === "PATCH") {
        patchBodies.push(JSON.parse(init.body as string));
        return jsonResponse({
          creator: {
            id: "creator-1",
            isPopular: true,
            popularNicheId: "niche-food",
            popularCampaignId: null,
            popularRank: 0,
          },
        });
      }
      if (url === "/api/admin/inspiration/popular") {
        return jsonResponse({ creators: creatorsPayload });
      }
      throw new Error(`unexpected fetch: ${url} ${init?.method}`);
    });

    renderTab();
    await openPopularCreatorsTab();

    let [campaignSelect, nicheSelect] = rowSelects();
    expect(campaignSelect.value).toBe("camp-fit");

    fireEvent.change(nicheSelect, { target: { value: "niche-food" } });

    await waitFor(() => {
      [campaignSelect] = rowSelects();
      expect(campaignSelect.value).toBe("");
    });
    expect(patchBodies).toEqual([
      { creatorId: "creator-1", isPopular: true, popularNicheId: "niche-food" },
    ]);
  });

  // REWRITTEN 2026-07-26. The "Popular" checkbox this used to click is gone —
  // it was the single control that silently did the HARD removal, which is
  // exactly what the owner complained about ("theres an option to just remove
  // them but I want [demote] as an option aswell"). The invariant it protected
  // — the campaign select must clear when a creator stops being popular — is
  // intact and now asserted through DEMOTE, the soft path most likely to
  // forget it.
  it("after Demote, the row's campaign select shows the placeholder even with 'Popular only' off", async () => {
    creatorsPayload = [baseCreator({ popularCampaignId: "camp-fit" })];
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/admin/niches") {
        return jsonResponse({
          niches: [
            { id: "niche-fitness", name: "Fitness" },
            { id: "niche-food", name: "Food" },
          ],
        });
      }
      if (url.startsWith("/api/admin/inspiration/popular-review")) {
        return jsonResponse({ count: 0, truncated: false, candidates: [] });
      }
      if (url === "/api/admin/campaigns") {
        return jsonResponse(CAMPAIGNS);
      }
      if (url === "/api/admin/inspiration/popular" && init?.method === "POST") {
        expect(JSON.parse(init.body as string)).toMatchObject({
          override: "DEMOTE",
        });
        return jsonResponse({
          creator: {
            id: "creator-1",
            isPopular: false,
            promotedByAdmin: false,
            excludedByAdmin: false,
          },
        });
      }
      if (url === "/api/admin/inspiration/popular") {
        return jsonResponse({ creators: creatorsPayload });
      }
      throw new Error(`unexpected fetch: ${url} ${init?.method}`);
    });

    renderTab();
    await openPopularCreatorsTab();

    // Show all creators (not just popular) so the row STAYS visible once its
    // own isPopular flips to false below — otherwise the row would simply
    // disappear and the assertion couldn't distinguish "cleared" from "gone".
    fireEvent.click(screen.getByLabelText("Popular only"));

    const row = () =>
      screen.getByText("@testcreator").closest(".surface-card") as HTMLElement;

    fireEvent.click(within(row()).getByRole("button", { name: /^Demote$/i }));

    await waitFor(() => {
      expect(within(row()).getByText("Not popular")).toBeInTheDocument();
    });

    const [campaignSelect] = rowSelects();
    expect(campaignSelect.value).toBe("");
  });
});
