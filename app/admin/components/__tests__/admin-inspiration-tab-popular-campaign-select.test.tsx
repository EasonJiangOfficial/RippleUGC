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
    excludedByAdmin: false,
    promotedByAdmin: false,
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

  it("changing the niche manually resets the campaign select to the placeholder", async () => {
    creatorsPayload = [baseCreator({ popularCampaignId: "camp-fit" })];
    renderTab();
    await openPopularCreatorsTab();

    let [campaignSelect, nicheSelect] = rowSelects();
    expect(campaignSelect.value).toBe("camp-fit");

    // Manual niche pick — no API call, local-only per the existing
    // "pick niche before checking the box" flow, but it must still clear the
    // now-stale campaign assignment shown in the OTHER select.
    fireEvent.change(nicheSelect, { target: { value: "niche-food" } });

    await waitFor(() => {
      [campaignSelect] = rowSelects();
      expect(campaignSelect.value).toBe("");
    });
    expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === "PATCH")).toBe(false);
  });

  // Repair round 1 (verifier-confirmed): the product's real "turn off
  // popular" path is the DELETE-backed removal (unchecking the row's Popular
  // checkbox, or the trash "Remove" button) — not setCreatorPopular directly.
  // It must clear popularCampaignId too, and the row must reflect that even
  // when "Popular only" is off (so a just-removed, no-longer-popular row
  // stays visible instead of being filtered out).
  it("after unchecking Popular, the row's campaign select shows the placeholder even with 'Popular only' off", async () => {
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
      if (url === "/api/admin/inspiration/popular" && (!init || init.method === undefined)) {
        return jsonResponse({ creators: creatorsPayload });
      }
      if (url === "/api/admin/campaigns") {
        return jsonResponse(CAMPAIGNS);
      }
      if (url === "/api/admin/inspiration/popular" && init?.method === "DELETE") {
        return jsonResponse({
          creator: {
            id: "creator-1",
            username: "testcreator",
            platform: "INSTAGRAM",
            isPopular: false,
          },
        });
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
    const popularCheckbox = within(row()).getByRole("checkbox");
    expect(popularCheckbox).toBeChecked();

    fireEvent.click(popularCheckbox); // uncheck -> durable DELETE removal

    await waitFor(() => {
      expect(within(row()).getByRole("checkbox")).not.toBeChecked();
    });

    const [campaignSelect] = rowSelects();
    expect(campaignSelect.value).toBe("");
  });
});
