// @vitest-environment jsdom
/**
 * Finances inline pay editor (CampaignPayEditor) — regression guard for the
 * PayStructureForm extraction (the form was pulled out of this component so
 * onboarding's StepPay can render the SAME editor).
 *
 * Asserts the pre-extraction behavior is preserved:
 *  - collapsed summary row + "Edit pay" toggle;
 *  - the editing form prefills from the campaign and SAVES THE SAME PATCH
 *    /api/campaigns/[id] body the pre-extraction editor sent (untouched
 *    basePayMinViews round-trips unchanged, viewBonusMode preserved, the
 *    inactive CPM lane cleared);
 *  - brand-linked campaigns stay read-only ("Set by <brand>", no editing);
 *  - a server rejection keeps the editor open and never fires onSaved.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

import { ToastProvider } from "@/lib/toast-context";
import {
  CampaignPayEditor,
  type CampaignPayInfo,
} from "@/components/finances/CampaignPayEditor";

const INFO: CampaignPayInfo = {
  id: "camp-1",
  paymentPerVideo: 25,
  basePayMinViews: 5000,
  viewBonuses: [
    { views: 10_000, bonus: 50 },
    { views: 100_000, bonus: 250 },
  ],
  viewBonusMode: "REPLACE",
  cpmRate: null,
  cpmViewUnit: 1000,
  cpmCapViews: null,
  cpmTiers: null,
  cpmMinViews: null,
  cpmMode: "ADD",
  tierEvaluationMode: "PER_VIDEO",
  viewAggregationMode: "HIGHEST",
  viewFreezeDays: null,
  retainerEnabled: false,
  retainerAmount: null,
  flatRateEnabled: false,
  flatRateAmount: null,
  brandName: null,
};

function installFetch(status = 200) {
  const fetchMock = vi.fn(() =>
    Promise.resolve({
      ok: status < 400,
      json: () =>
        Promise.resolve(status < 400 ? { id: "camp-1" } : { error: "Rejected by server" }),
    } as unknown as Response),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function renderEditor(info: CampaignPayInfo = INFO, onSaved = vi.fn()) {
  render(
    <ToastProvider>
      <CampaignPayEditor info={info} onSaved={onSaved} />
    </ToastProvider>,
  );
  return onSaved;
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CampaignPayEditor — summary + edit toggle", () => {
  it("shows the pay summary and opens the shared form prefilled on Edit pay", () => {
    installFetch();
    renderEditor();
    expect(screen.getByText(/\$25\.00\/video · 2 view bonus tiers/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Edit pay structure" }));

    expect((screen.getByLabelText("Base pay per video") as HTMLInputElement).value).toBe("25");
    expect(
      (screen.getByLabelText("Minimum views for base pay") as HTMLInputElement).value,
    ).toBe("5000");
    const tierViews = screen.getAllByLabelText("Bonus tier views");
    expect(tierViews.map((i) => (i as HTMLInputElement).value)).toEqual([
      "10000",
      "100000",
    ]);
  });

  it("renders brand-linked campaigns read-only with no edit affordance", () => {
    installFetch();
    renderEditor({ ...INFO, brandName: "Acme Co" });
    expect(screen.getByText(/Set by Acme Co/)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Edit pay structure" }),
    ).not.toBeInTheDocument();
  });
});

describe("CampaignPayEditor — saving through PATCH /api/campaigns/[id]", () => {
  it("sends the pre-extraction body shape and collapses back on success", async () => {
    const fetchMock = installFetch();
    const onSaved = renderEditor();

    fireEvent.click(screen.getByRole("button", { name: "Edit pay structure" }));
    fireEvent.change(screen.getByLabelText("Base pay per video"), {
      target: { value: "30" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/campaigns/camp-1");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body as string)).toEqual({
      paymentPerVideo: 30,
      // Untouched min-views round-trips unchanged, as before the extraction.
      basePayMinViews: 5000,
      // CPM lane off clears the WHOLE lane: rate AND tiers (#955 verifier —
      // stale tiers kept the engine's CPM lane active) AND the cap / minimum
      // gates, which used to be cleared only by the brand page's own merge and
      // so leaked stale values on every other call site.
      cpmRate: null,
      cpmTiers: [],
      cpmCapViews: null,
      cpmMinViews: null,
      // cpmMode + tierEvaluationMode ride in EVERY body now that the shared
      // form is their only editor (B1's "Advanced CPM" disclosure). With the
      // CPM lane off, tier evaluation resets so COMBINED_FLAT can't linger.
      cpmMode: "ADD",
      tierEvaluationMode: "PER_VIDEO",
      viewBonuses: [
        { views: 10_000, bonus: 50 },
        { views: 100_000, bonus: 250 },
      ],
      viewBonusMode: "REPLACE",
      // Stack 2 counting rules + retainer + flat rate ride in EVERY form body
      // now (the shared editor always emits them). Both fixed-amount lanes are
      // off here, so each clears to (false, null); aggregation defaults to
      // HIGHEST and the freeze window carries the form's prefilled 14.
      viewAggregationMode: "HIGHEST",
      viewFreezeDays: 14,
      retainerEnabled: false,
      retainerAmount: null,
      flatRateEnabled: false,
      flatRateAmount: null,
    });
    // Editor collapsed back to the summary row.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Edit pay structure" })).toBeInTheDocument(),
    );
  });

  it("keeps the editor open and never fires onSaved when the server rejects", async () => {
    let rejectRequest!: (response: Response) => void;
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => {
      rejectRequest = resolve;
    }));
    vi.stubGlobal("fetch", fetchMock);
    const onSaved = renderEditor();

    fireEvent.click(screen.getByRole("button", { name: "Edit pay structure" }));
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: /^Saving…$/ })).toBeDisabled();
    rejectRequest({
      ok: false,
      json: () => Promise.resolve({ error: "Rejected by server" }),
    } as Response);

    // The failed request settles; editing is still available for a retry.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Save$/ })).toBeEnabled(),
    );
    expect(onSaved).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("button", { name: "Edit pay structure" }),
    ).not.toBeInTheDocument();
  });

  it("blocks garbage client-side: negative base pay never reaches fetch", () => {
    const fetchMock = installFetch();
    renderEditor();
    fireEvent.click(screen.getByRole("button", { name: "Edit pay structure" }));
    fireEvent.change(screen.getByLabelText("Base pay per video"), {
      target: { value: "-10" },
    });
    expect(screen.getByRole("alert")).toHaveTextContent(/non-negative/i);
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
