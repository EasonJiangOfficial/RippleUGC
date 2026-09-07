// @vitest-environment jsdom
/**
 * Creator campaign detail page — the pay-save round trip (finding M1).
 *
 * The page reconciles its local `campaign` state from the row the PATCH echoes
 * back. That merge used `updated.X ?? prev.X` for the four Stack 2 fields,
 * which conflates "the server persisted null" with "the server did not send
 * this field". Every one of those four CAN legitimately persist as null/false:
 *
 *   - viewFreezeDays: null  === "inherit the admin site default"
 *   - retainerAmount: null  === "the retainer lane is off"
 *
 * so clearing either one saved correctly and then REVERTED in the UI. Because
 * the shared PayStructureForm is remounted by `key=` on the edit toggle and
 * seeds from that reverted state, the very next save wrote the stale number
 * back to the database — a silent un-clear. For the retainer that is a money
 * seam: (retainerEnabled: true, retainerAmount: null) is exactly the row
 * `activeRetainerAmount` (lib/pay-cycle-service.ts) reads as the lane being
 * OFF, so a UI that keeps claiming "$500" describes a payout that never runs.
 *
 * These tests drive the REAL page: clear a field, save, re-open the editor and
 * assert the editor now shows the cleared value. All network is stubbed.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";

import { ToastProvider } from "@/lib/toast-context";

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "camp-1" }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/campaigns/camp-1",
}));

// framer-motion → plain elements, cached per tag so re-renders never remount
// the subtree and wipe controlled input state.
vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(tag, function Motion({ children, ...props }: Record<string, unknown>) {
        const {
          initial: _i,
          animate: _a,
          exit: _e,
          transition: _t,
          whileHover: _wh,
          whileTap: _wt,
          layout: _l,
          variants: _v,
          ...rest
        } = props as Record<string, unknown>;
        return React.createElement(tag, rest, children as never);
      });
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, key: string) => passthrough(String(key)) }),
  };
});

// recharts → inert passthroughs (jsdom has no SVG layout).
vi.mock("recharts", () => {
  const React = require("react");
  const Passthrough = ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", null, children);
  const names = [
    "ResponsiveContainer",
    "AreaChart",
    "Area",
    "LineChart",
    "Line",
    "BarChart",
    "Bar",
    "XAxis",
    "YAxis",
    "CartesianGrid",
    "Tooltip",
    "Legend",
    "PieChart",
    "Pie",
    "Cell",
    "ReferenceLine",
  ];
  return Object.fromEntries(names.map((n) => [n, Passthrough]));
});

// Sibling sections own their own fetches and payload shapes; none of them
// touch the pay seam under test, and a catch-all `{}` response crashes them.
vi.mock("@/components/campaigns/CampaignStatsCard", () => ({
  CampaignStatsCard: () => null,
}));
vi.mock("@/components/campaigns/InspirationSection", () => ({
  InspirationSection: () => null,
}));
vi.mock("@/components/campaigns/CampaignLeaderboard", () => ({
  CampaignLeaderboard: () => null,
}));
vi.mock("@/components/campaigns/CampaignCreatorLeaderboard", () => ({
  CampaignCreatorLeaderboard: () => null,
}));
vi.mock("@/components/campaigns/CampaignFeedbackFeed", () => ({
  CampaignFeedbackFeed: () => null,
}));
vi.mock("@/components/campaigns/analytics/CampaignAnalyticsSection", () => ({
  CampaignAnalyticsSection: () => null,
}));
vi.mock("@/components/campaigns/SponsoredClickStats", () => ({
  SponsoredClickStats: () => null,
}));
vi.mock("@/components/brand/DocumentList", () => ({ DocumentList: () => null }));
vi.mock("@/components/creator/CampaignIncomeOutlook", () => ({
  CampaignIncomeOutlook: () => null,
}));
vi.mock("@/components/creator/PayoutInfoCard", () => ({ PayoutInfoCard: () => null }));
vi.mock("@/components/creator/CreatorPayoutPrompt", () => ({
  CreatorPayoutPrompt: () => null,
}));

import CampaignDetailPage from "@/app/campaigns/[id]/page";

/** A campaign with BOTH clearable Stack 2 fields set to non-null values. */
const CAMPAIGN = {
  id: "camp-1",
  name: "My campaign",
  color: null,
  description: null,
  brandId: null,
  brandSponsored: false,
  brand: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  archivedAt: null,
  paymentPerVideo: 25,
  basePayMinViews: 0,
  viewBonuses: [],
  viewBonusMode: "REPLACE",
  cpmRate: null,
  cpmViewUnit: 1000,
  cpmCapViews: null,
  cpmTiers: null,
  cpmMode: "ADD",
  cpmMinViews: null,
  tierEvaluationMode: "PER_VIDEO",
  viewAggregationMode: "HIGHEST",
  viewFreezeDays: 30,
  retainerEnabled: true,
  retainerAmount: 500,
  defaultHashtags: null,
  notes: null,
  dailyVideos: 1,
  connectedAccounts: [],
  scheduledPosts: [],
  _count: { scheduledPosts: 0, connectedAccounts: 0 },
};

let patchBodies: Record<string, unknown>[];
/** The row the server echoes back — starts as CAMPAIGN, PATCHes are applied. */
let serverRow: Record<string, unknown>;

function stubFetch() {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const json = (body: unknown) =>
      ({ ok: true, status: 200, json: async () => body }) as unknown as Response;

    if ((init?.method ?? "GET") === "PATCH" && url === "/api/campaigns/camp-1") {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      patchBodies.push(body);
      // A real PATCH persists exactly what it was sent and echoes the FULL row.
      serverRow = { ...serverRow, ...body };
      return json(serverRow);
    }
    if (url.startsWith("/api/campaigns/camp-1/refresh-views")) {
      return json({ refreshesRemaining: 3, maxRefreshes: 3, isAdmin: false });
    }
    if (url.startsWith("/api/campaigns/camp-1/videos")) return json({ videos: [] });
    if (url.startsWith("/api/posts/graph-data")) return json([]);
    if (url === "/api/campaigns/camp-1") return json(serverRow);
    if (url.startsWith("/api/user/plan")) return json({ plan: "PRO" });
    return json({});
  });
}

/** The Revenue Tracking card's own header row — the page has other Edit buttons. */
const revenueHeader = () =>
  screen
    .getByRole("heading", { name: "Revenue Tracking" })
    .closest("div.justify-between") as HTMLElement;
const editButton = () => within(revenueHeader()).getByRole("button", { name: /^Edit$/ });
const freezeInput = () => screen.getByLabelText("View freeze days") as HTMLInputElement;
const retainerToggle = () => screen.getByRole("button", { name: "Retainer" });
const amountInput = () => screen.getByLabelText("Retainer amount") as HTMLInputElement;
const saveButton = () => screen.getByRole("button", { name: /^Save$/ });

async function renderPageAndEdit() {
  render(
    <ToastProvider>
      <CampaignDetailPage />
    </ToastProvider>,
  );
  // Wait on the CARD, not on a pay input: the read-only state is a summary
  // now, so the inputs only exist once Edit has been clicked.
  await screen.findByRole("heading", { name: "Revenue Tracking" });
  fireEvent.click(editButton());
  await screen.findByLabelText("Base pay per video");
}

beforeEach(() => {
  patchBodies = [];
  serverRow = { ...CAMPAIGN };
  vi.stubGlobal("fetch", stubFetch());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("CampaignDetailPage — clearing a Stack 2 field survives the save (M1)", () => {
  it("clearing viewFreezeDays back to inherit does not revert to the old override", async () => {
    await renderPageAndEdit();
    expect(freezeInput().value).toBe("30");

    fireEvent.change(freezeInput(), { target: { value: "" } });
    fireEvent.click(saveButton());

    await waitFor(() => expect(patchBodies.length).toBe(1));
    // The save itself was always correct — null reached the server.
    expect(patchBodies[0].viewFreezeDays).toBeNull();

    // The reconciled UI is what regressed. Re-open the editor (the form is
    // remounted by `key=`, so it re-seeds from page state).
    //
    // THE INVARIANT UNDER TEST is that the STALE OVERRIDE is gone — with
    // `?? prev` the field came back as "30", and the next save silently wrote
    // 30 back. That is still pinned below.
    //
    // What CHANGED (owner 2026-07-26): the field no longer re-seeds BLANK. A
    // campaign whose viewFreezeDays is null now prefills the platform default
    // (14) as a real editable value, so "inherit" reads as 14 on screen. The
    // cleared save above still persisted null — only the redisplay differs.
    await waitFor(() => expect(editButton()).toBeInTheDocument());
    fireEvent.click(editButton());
    expect(freezeInput().value).not.toBe("30");
    expect(freezeInput().value).toBe("14");
  });

  it("turning the retainer OFF does not leave the old amount in page state", async () => {
    await renderPageAndEdit();
    expect(retainerToggle()).toHaveAttribute("aria-pressed", "true");
    expect(amountInput().value).toBe("500");

    fireEvent.click(retainerToggle()); // ON → OFF clears the whole lane
    fireEvent.click(saveButton());

    await waitFor(() => expect(patchBodies.length).toBe(1));
    expect(patchBodies[0].retainerEnabled).toBe(false);
    expect(patchBodies[0].retainerAmount).toBeNull();

    await waitFor(() => expect(editButton()).toBeInTheDocument());
    fireEvent.click(editButton());
    expect(retainerToggle()).toHaveAttribute("aria-pressed", "false");
    // Re-arming the lane must start from empty, not from the stale $500 that
    // `?? prev` restored — otherwise the next save silently re-writes it.
    fireEvent.click(retainerToggle());
    expect(amountInput().value).toBe("");
  });

  it("a SECOND save after a clear re-sends the cleared value, not the stale one", async () => {
    // The compounding half of M1: the reverted page state re-seeds the
    // remounted form, so the next unrelated pay edit writes the old number
    // back to the database without anyone touching that field.
    await renderPageAndEdit();
    fireEvent.change(freezeInput(), { target: { value: "" } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(patchBodies.length).toBe(1));

    await waitFor(() => expect(editButton()).toBeInTheDocument());
    fireEvent.click(editButton());
    fireEvent.change(screen.getByLabelText("Base pay per video"), {
      target: { value: "30" },
    });
    fireEvent.click(saveButton());

    await waitFor(() => expect(patchBodies.length).toBe(2));
    expect(patchBodies[1].paymentPerVideo).toBe(30);
    // THE M1 INVARIANT: the second save must NOT resurrect the stale 30 the
    // user cleared. That is the bug this test exists for, and it still holds.
    expect(patchBodies[1].viewFreezeDays).not.toBe(30);
    // What it sends instead is the form's prefilled default (owner
    // 2026-07-26). NOTE the deliberate consequence: a field cleared to
    // "inherit" redisplays as 14 on the next edit, so an unrelated later save
    // pins an explicit 14 rather than re-sending null. Behaviourally identical
    // today (SiteSettings.viewFreezeDays is also 14) and it matches what
    // lib/brand-campaign.ts already stamps on new brand campaigns; it diverges
    // only if an admin moves the site-wide value afterwards.
    expect(patchBodies[1].viewFreezeDays).toBe(14);
  });
});

/**
 * Owner, 2026-08-24: "deactivating campaigns shouldnt be on the revenue
 * section on the campaign page it should be a button near the top right of
 * the campaign page across from the campaign name".
 *
 * Deactivating stops new daily planner rows and hides the deal from active
 * surfaces — a PAGE-level action that had nothing to do with the pay
 * structure it was sitting inside. These assert the placement, not the
 * styling, so a future refactor is free to restyle it but not to put it back.
 */
describe("CampaignDetailPage — the deal status control is page-level", () => {
  it("renders Deactivate in the header beside the deal name, not inside Revenue Tracking", async () => {
    render(
      <ToastProvider>
        <CampaignDetailPage />
      </ToastProvider>,
    );
    await screen.findByRole("heading", { name: "Revenue Tracking" });

    const status = screen.getByTestId("deal-status-control");
    const card = screen.getByTestId("revenue-tracking-card");
    expect(card.contains(status)).toBe(false);

    // Across from the deal name: they share the header's justify-between row.
    const name = screen.getByRole("heading", { name: "My campaign" });
    const headerRow = status.parentElement as HTMLElement;
    expect(headerRow.className).toContain("justify-between");
    expect(headerRow.contains(name)).toBe(true);

    expect(within(status).getByRole("button", { name: "Deactivate" })).toBeTruthy();
  });

  /**
   * ⛳⛳ THE SENTENCE MOVED, THE REASSURANCE DID NOT (owner, 2026-08-31, on a
   * screenshot of this row: *"move this subtext into an i icon next to it or
   * something instead of having this big paragraph out"*).
   *
   * This case used to pin the whole three-sentence paragraph on screen. The
   * paragraph is gone, and the assertion is deliberately SPLIT rather than
   * deleted, because the two halves have opposite rules:
   *
   *   1. "REVERSIBLE" MUST STAY VISIBLE. It is the answer to the hesitation
   *      that "Deactivate" causes, and it is needed BEFORE the click, not
   *      after. A screen showing a destructive-sounding button with the
   *      calming half hidden behind a hover would be strictly worse than the
   *      paragraph it replaced.
   *   2. THE MECHANICS may hide. Planner rows, active surfaces and "earnings
   *      are kept" are detail, so they are one deliberate interaction away in
   *      `components/ui/InfoTip.tsx` — still pinned, exactly, just not
   *      printed. Its trigger is a real <button>, so it is reachable by
   *      keyboard and by tap, which a bare `title` never was.
   */
  it("keeps the word REVERSIBLE on screen, and the mechanics one click away", async () => {
    render(
      <ToastProvider>
        <CampaignDetailPage />
      </ToastProvider>,
    );
    await screen.findByRole("heading", { name: "Revenue Tracking" });

    const control = within(screen.getByTestId("deal-status-control"));
    expect(control.getByTestId("deal-status-reassurance").textContent).toBe(
      "Reversible",
    );

    fireEvent.click(control.getByTestId("deal-status-detail-trigger"));
    const detail = await screen.findByTestId("deal-status-detail");
    expect(detail.textContent).toMatch(
      /Deactivating stops new daily planner rows and hides this UGC deal from active surfaces\. Earnings and past posts stay intact, and you can reactivate it anytime\./,
    );
  });

  it("still asks for a confirm before deactivating, and never on the way back", async () => {
    const confirmSpy = vi.fn(() => false);
    vi.stubGlobal("confirm", confirmSpy);

    render(
      <ToastProvider>
        <CampaignDetailPage />
      </ToastProvider>,
    );
    await screen.findByRole("heading", { name: "Revenue Tracking" });

    fireEvent.click(
      within(screen.getByTestId("deal-status-control")).getByRole("button", {
        name: "Deactivate",
      }),
    );
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    // Declined — nothing was archived.
    expect(
      within(screen.getByTestId("deal-status-control")).getByRole("button", {
        name: "Deactivate",
      }),
    ).toBeTruthy();
  });
});
