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
import {
  closeOptions,
  openOptions,
  pickOption,
  selectedText,
} from "@/__tests__/helpers/select-field";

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
    // Closed brand master — still assignable for inspiration (owner 2026-07-28).
    {
      id: "camp-axle",
      name: "Axle Platform",
      isJoinable: false,
      niche: { id: "niche-cars", name: "Cars" },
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

/** Scope to the creator row's two SelectField triggers: [0] campaign-assign, [1] niche. */
function rowSelects(): HTMLElement[] {
  const row = screen.getByText("@testcreator").closest(".surface-card");
  if (!row) throw new Error("creator row not found");
  return within(row as HTMLElement).getAllByRole("combobox") as HTMLElement[];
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
    expect(selectedText(campaignSelect)).toBe("No UGC deal");
  });

  it("initial render shows a persisted popularCampaignId from the list payload", async () => {
    creatorsPayload = [baseCreator({ popularCampaignId: "camp-food" })];
    renderTab();
    await openPopularCreatorsTab();

    const [campaignSelect] = rowSelects();
    expect(selectedText(campaignSelect)).toBe("Food Drop");
  });

  it("a stored campaign missing from the loaded options renders the placeholder", async () => {
    creatorsPayload = [baseCreator({ popularCampaignId: "camp-retired" })];
    renderTab();
    await openPopularCreatorsTab();

    const [campaignSelect] = rowSelects();
    expect(selectedText(campaignSelect)).toBe("No UGC deal");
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
    expect(selectedText(campaignSelect)).toBe("No UGC deal");

    await pickOption(campaignSelect, "Food Drop");

    await waitFor(() => {
      expect(selectedText(rowSelects()[0])).toBe("Food Drop");
    });
  });

  it("selecting No campaign clears popularCampaignId and keeps the niche", async () => {
    creatorsPayload = [
      baseCreator({
        popularCampaignId: "camp-fit",
        popularNicheId: "niche-fitness",
      }),
    ];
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
        const body = JSON.parse(init.body as string);
        patchBodies.push(body);
        expect(body).toMatchObject({
          creatorId: "creator-1",
          isPopular: true,
          campaignId: null,
          popularNicheId: "niche-fitness",
        });
        return jsonResponse({
          creator: {
            id: "creator-1",
            isPopular: true,
            popularNicheId: "niche-fitness",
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

    const [campaignSelect] = rowSelects();
    expect(selectedText(campaignSelect)).toBe("Fitness Push");
    expect(
      openOptions(campaignSelect).map((o) => o.textContent),
    ).toContain("No UGC deal");
    closeOptions();

    await pickOption(campaignSelect, "No UGC deal");

    await waitFor(() => {
      expect(selectedText(rowSelects()[0])).toBe("No UGC deal");
    });
    expect(patchBodies).toHaveLength(1);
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
    expect(selectedText(campaignSelect)).toBe("Fitness Push");

    await pickOption(nicheSelect, "Food");

    await waitFor(() => {
      [campaignSelect] = rowSelects();
      expect(selectedText(campaignSelect)).toBe("No UGC deal");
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
    expect(selectedText(campaignSelect)).toBe("No UGC deal");
  });
});

/**
 * The bug this PR fixes: a creator whose row visibly shows the blue
 * `Campaign: X` chip (derivedCampaignName) still read as "Assign to
 * campaign…" (unassigned) in the <select>, because the select only ever
 * bound to popularCampaignId (the PERSISTED assignment) and never looked at
 * derivedCampaignId (the server-derived one, from InspirationSource →
 * Campaign). Mirrors the niche select's established "auto, not yet
 * persisted" treatment: derived-but-unpersisted shows as selected, styled
 * and titled distinctly, and a stored/derived id absent from the loaded
 * joinable campaigns still coerces to the placeholder.
 */
describe("AdminInspirationTab — Popular Creators campaign select shows the derived campaign", () => {
  it("shows the derived campaign as selected — styled and titled as derived — when nothing is persisted", async () => {
    creatorsPayload = [
      baseCreator({
        popularCampaignId: null,
        derivedCampaignId: "camp-food",
        derivedCampaignName: "Food Drop",
        derivedCampaignKind: "CAMPAIGN",
      }),
    ];
    renderTab();
    await openPopularCreatorsTab();

    const [campaignSelect] = rowSelects();
    expect(selectedText(campaignSelect)).toBe("Food Drop");
    // RIPPLE x LINEAR redesign: the "auto-derived" edge is a --color-primary
    // color-mix now (Tailwind 3.4 compiles `[var(--x)]/NN` to zero CSS).
    expect(campaignSelect.className).toContain(
      "border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)]",
    );
    expect(campaignSelect.title).toMatch(/auto-derived/i);
  });

  it("a derived campaign NOT in the loaded joinable campaigns still coerces to the placeholder", async () => {
    creatorsPayload = [
      baseCreator({
        popularCampaignId: null,
        derivedCampaignId: "camp-retired",
        derivedCampaignName: "Retired Push",
        derivedCampaignKind: "CAMPAIGN",
      }),
    ];
    renderTab();
    await openPopularCreatorsTab();

    const [campaignSelect] = rowSelects();
    expect(selectedText(campaignSelect)).toBe("No UGC deal");
  });

  it("a persisted value wins over a different derived value, without the derived styling", async () => {
    creatorsPayload = [
      baseCreator({
        popularCampaignId: "camp-fit",
        derivedCampaignId: "camp-food",
        derivedCampaignName: "Food Drop",
        derivedCampaignKind: "CAMPAIGN",
      }),
    ];
    renderTab();
    await openPopularCreatorsTab();

    const [campaignSelect] = rowSelects();
    expect(selectedText(campaignSelect)).toBe("Fitness Push");
    expect(campaignSelect.className).not.toContain(
      "border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)]",
    );
  });
});

/**
 * Bulk "assign all that already have a campaign" (owner: "can you auto
 * assign all of them" … "that have a campaign attached alraedy"). Reuses the
 * exact same PATCH the per-row select uses (assignToCampaign →
 * setCreatorPopular's `campaignId` input) for every creator whose
 * derivedCampaignId is set and popularCampaignId is null — but only when
 * that's actually safe:
 *   - not popular            → skip (never promotes as a side effect)
 *   - a manual niche is set  → skip (#112 — the bulk classifier and
 *                              setCreatorPopular's fill-if-null guard share
 *                              ONE predicate, hasManuallySetNiche, so a
 *                              manual niche is protected the same way here
 *                              as it is on the per-row select)
 *   - the derived campaign isn't one of the loaded joinable masters → skip
 *     (the per-row path could never assign to it either)
 *   - already has a popularCampaignId → not a candidate at all
 */
describe("AdminInspirationTab — closed brand campaigns are assignable", () => {
  it("lists a non-joinable brand master with a niche in the campaign select", async () => {
    creatorsPayload = [
      baseCreator({
        popularNicheId: null,
        popularCampaignId: null,
        derivedCampaignId: "camp-axle",
        derivedCampaignName: "Axle Platform",
        derivedCampaignKind: "CAMPAIGN",
        derivedNicheId: "niche-cars",
      }),
    ];
    fetchMock.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/admin/niches") {
          return jsonResponse({
            niches: [
              { id: "niche-fitness", name: "Fitness" },
              { id: "niche-food", name: "Food" },
              { id: "niche-cars", name: "Cars" },
            ],
          });
        }
        if (url.startsWith("/api/admin/inspiration/popular-review")) {
          return jsonResponse({ count: 0, truncated: false, candidates: [] });
        }
        if (url === "/api/admin/campaigns") {
          return jsonResponse(CAMPAIGNS);
        }
        if (url.startsWith("/api/admin/inspiration/popular")) {
          return jsonResponse({ creators: creatorsPayload });
        }
        throw new Error(`unexpected fetch: ${url} ${init?.method}`);
      },
    );
    renderTab();
    fireEvent.click(screen.getByRole("button", { name: /Popular Creators/i }));
    await waitFor(() => {
      expect(screen.getByText("@testcreator")).toBeInTheDocument();
    });

    const campaignSelect = within(
      screen.getByText("@testcreator").closest(".surface-card") as HTMLElement,
    ).getAllByRole("combobox")[0] as HTMLElement;
    const optionLabels = openOptions(campaignSelect).map((o) => o.textContent);
    expect(optionLabels).toContain("Axle Platform");
    closeOptions();
    expect(selectedText(campaignSelect)).toBe("Axle Platform");
  });
});

describe("AdminInspirationTab — bulk-assign derived campaigns", () => {
  function creatorRow(username: string): HTMLElement {
    const row = screen.getByText(`@${username}`).closest(".surface-card");
    if (!row) throw new Error(`row not found for @${username}`);
    return row as HTMLElement;
  }

  function selectsForRow(username: string): HTMLElement[] {
    return within(creatorRow(username)).getAllByRole(
      "combobox",
    ) as HTMLElement[];
  }

  function bulkButton(): HTMLElement {
    return screen.getByRole("button", {
      name: /Assign \d+ derived UGC deals?/i,
    });
  }

  async function openPopularCreatorsTabShowAll() {
    fireEvent.click(screen.getByRole("button", { name: /Popular Creators/i }));
    await waitFor(() => {
      expect(screen.getByText("@eligible1")).toBeInTheDocument();
    });
    // Several fixture rows are deliberately NOT popular (to exercise the
    // not-promoted skip rule) — show them too, or they wouldn't render at all
    // under the default "Popular only" filter.
    fireEvent.click(screen.getByLabelText("Popular only"));
  }

  const eligible = baseCreator({
    id: "creator-eligible",
    username: "eligible1",
    isPopular: true,
    popularNicheId: null,
    popularCampaignId: null,
    derivedCampaignId: "camp-food",
    derivedCampaignName: "Food Drop",
    derivedCampaignKind: "CAMPAIGN",
  });
  const notPromoted = baseCreator({
    id: "creator-not-promoted",
    username: "notpromoted1",
    isPopular: false,
    promotedByAdmin: false,
    popularNicheId: null,
    popularCampaignId: null,
    derivedCampaignId: "camp-food",
    derivedCampaignName: "Food Drop",
    derivedCampaignKind: "CAMPAIGN",
  });
  const manualNiche = baseCreator({
    id: "creator-manual-niche",
    username: "manualniche1",
    isPopular: true,
    popularNicheId: "niche-fitness",
    popularCampaignId: null,
    derivedCampaignId: "camp-food",
    derivedCampaignName: "Food Drop",
    derivedCampaignKind: "CAMPAIGN",
  });
  const notJoinable = baseCreator({
    id: "creator-not-joinable",
    username: "notjoinable1",
    isPopular: true,
    popularNicheId: null,
    popularCampaignId: null,
    derivedCampaignId: "camp-retired",
    derivedCampaignName: "Retired Push",
    derivedCampaignKind: "CAMPAIGN",
  });
  const alreadyAssigned = baseCreator({
    id: "creator-already-assigned",
    username: "already1",
    isPopular: true,
    popularNicheId: "niche-fitness",
    popularCampaignId: "camp-fit",
    derivedCampaignId: "camp-food",
    derivedCampaignName: "Food Drop",
    derivedCampaignKind: "CAMPAIGN",
  });
  const noDerived = baseCreator({
    id: "creator-no-derived",
    username: "noderived1",
    isPopular: true,
    popularNicheId: null,
    popularCampaignId: null,
    derivedCampaignId: null,
    derivedCampaignName: null,
    derivedCampaignKind: null,
  });

  beforeEach(() => {
    creatorsPayload = [
      eligible,
      notPromoted,
      manualNiche,
      notJoinable,
      alreadyAssigned,
      noDerived,
    ];
  });

  function setupFetch(patchBodies: unknown[]) {
    fetchMock.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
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
        if (
          url === "/api/admin/inspiration/popular" &&
          init?.method === "PATCH"
        ) {
          const body = JSON.parse(init.body as string);
          patchBodies.push(body);
          return jsonResponse({
            creator: {
              id: body.creatorId,
              isPopular: true,
              popularNicheId: "niche-food",
              popularCampaignId: body.campaignId,
              popularRank: 0,
            },
          });
        }
        if (url.startsWith("/api/admin/inspiration/popular")) {
          return jsonResponse({ creators: creatorsPayload });
        }
        throw new Error(`unexpected fetch: ${url} ${init?.method}`);
      },
    );
  }

  it("shows the eligible count (and the excluded count) before the click, and disables at zero", async () => {
    setupFetch([]);
    renderTab();
    await openPopularCreatorsTabShowAll();

    const button = bulkButton();
    expect(button).toBeEnabled();
    expect(button.textContent).toMatch(/Assign 1 derived UGC deal\b/);
    // 3 candidates are excluded: not-promoted, manual-niche (#112 — a
    // manually-set niche is never silently attached to a campaign), and
    // not-joinable. already-assigned and no-derived aren't candidates at all.
    expect(
      screen.getByText(/3 more have a derived UGC deal but are excluded/),
    ).toBeInTheDocument();
  });

  it("assigns only the eligible creator via the same PATCH the per-row select uses, leaves every skipped row untouched (including the manual-niche one), and the count goes to zero", async () => {
    const patchBodies: unknown[] = [];
    setupFetch(patchBodies);
    renderTab();
    await openPopularCreatorsTabShowAll();

    fireEvent.click(bulkButton());

    await waitFor(() => {
      expect(selectedText(selectsForRow("eligible1")[0])).toBe("Food Drop");
    });

    // Exactly one PATCH: the niche-less eligible row. #112 — the
    // manual-niche row is no longer bulk-assigned at all (hasManuallySetNiche
    // skips it in classifyBulkAssignCandidates), so no PATCH is ever sent for
    // it and its stored popularNicheId can never be clobbered.
    expect(patchBodies).toEqual([
      {
        creatorId: "creator-eligible",
        isPopular: true,
        campaignId: "camp-food",
      },
    ]);

    // Not promoted — no PATCH fired for it (verified above), and its select
    // stays disabled. It still DISPLAYS the derived campaign (a display
    // concern, same as the niche select's "Auto: X" default — see
    // campaignSelectState), it just was never written to the DB.
    expect(selectedText(selectsForRow("notpromoted1")[0])).toBe("Food Drop");
    expect(selectsForRow("notpromoted1")[0]).toBeDisabled();
    // Manual niche row: skipped by the bulk classifier, so never PATCHed
    // (verified above) and its popularCampaignId stays null — the select
    // still DISPLAYS the derived campaign (same display-only convention as
    // notpromoted1) but it is interactive (isPopular is true), unlike the
    // not-promoted row.
    expect(selectedText(selectsForRow("manualniche1")[0])).toBe("Food Drop");
    expect(selectsForRow("manualniche1")[0]).not.toBeDisabled();
    // Derived campaign not in the loaded joinable list — coerces to the
    // placeholder for display too (campaignSelectState's own guarantee), and
    // no PATCH was ever a possibility for it.
    expect(selectedText(selectsForRow("notjoinable1")[0])).toBe("No UGC deal");
    // Already had a popularCampaignId — untouched, still its own value.
    expect(selectedText(selectsForRow("already1")[0])).toBe("Fitness Push");

    // Nothing left to assign now that the one eligible creator is done.
    await waitFor(() => {
      expect(bulkButton()).toBeDisabled();
    });
    expect(bulkButton().textContent).toMatch(/Assign 0 derived UGC deals\b/);
  });
});
