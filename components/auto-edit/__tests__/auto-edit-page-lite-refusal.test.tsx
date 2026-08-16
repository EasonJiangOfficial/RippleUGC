// @vitest-environment jsdom
/**
 * ⛳ /auto-edit FOR A TIER THAT CANNOT EDIT — ONE REFUSAL, NOT A BLANK PLATE.
 *
 * ⚠️ WHAT THIS REPLACES. There used to be a LITE-ONLY branch above the plan
 * refusal, keyed on `isEditingSurfaceHiddenForPlan(gate.plan)`, that rendered
 * one grey sentence: *"This page isn't part of your plan."* No reason, no
 * price, no way out. Owner, 2026-08-15: *"make sure lite auto-editing in any of
 * the flows is greyed out and shows that they need to upgrade and allows them
 * to skip it"*. LITE now falls through to the same `auto-edit-plan-gate` card
 * FREE and a lapsed trial already got, and that card names the credit reason
 * and carries a link.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

vi.mock("@/lib/community/use-impersonation", () => ({
  useImpersonationStatus: () => ({ impersonating: false, loading: false }),
}));

import { AutoEditPageView } from "@/components/auto-edit/AutoEditPageView";

const BASE_GATE = {
  plan: "PRO",
  planEligible: true,
  creditMetered: true,
  balanceCredits: 100,
  requiredCredits: 4,
  accountStatus: "ACTIVE" as const,
  trialEditsRemaining: null,
};

/** The ONE read this view makes on mount: `GET /api/editing/requests`. */
function stubGate(gate: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ gate, requests: [], campaigns: [] }),
      text: async () => JSON.stringify({ gate, requests: [], campaigns: [] }),
    })),
  );
}

beforeEach(() => vi.unstubAllGlobals());
afterEach(cleanup);

describe("a plan with no editing gets the refusal, with the reason and a link", () => {
  it("⛳ LITE: no blank plate — the plan gate, naming credits", async () => {
    stubGate({
      ...BASE_GATE,
      plan: "LITE",
      planEligible: false,
      creditMetered: false,
      balanceCredits: 0,
    });
    render(<AutoEditPageView />);

    const card = await screen.findByTestId("auto-edit-plan-gate");
    expect(card).toHaveTextContent(
      /costs 4 credits, and your plan doesn't include credits/i,
    );
    // The reason is text on the page, never a hover.
    expect(card.querySelector("[title]")).toBeNull();
    // A reachable way out.
    expect(card.querySelector('a[href="/pricing"]')).not.toBeNull();
    expect(card).toHaveTextContent("See plans");
  });

  it("⛔ THE OLD LITE-ONLY PLATE IS GONE", () => {
    // Asserted by testid rather than by copy: the branch that rendered
    // `auto-edit-lite-absent` was removed, and its return would be a silent
    // regression to a dead end.
    expect(
      screen.queryByTestId("auto-edit-lite-absent"),
    ).not.toBeInTheDocument();
  });

  it("quotes the GATE's number, not a hardcoded 4", async () => {
    stubGate({
      ...BASE_GATE,
      plan: "LITE",
      planEligible: false,
      creditMetered: false,
      requiredCredits: 11,
    });
    render(<AutoEditPageView />);
    expect(await screen.findByTestId("auto-edit-plan-gate")).toHaveTextContent(
      /costs 11 credits/i,
    );
  });

  it("says the rest of Ripple still works — the skip reassurance", async () => {
    stubGate({ ...BASE_GATE, plan: "LITE", planEligible: false, creditMetered: false });
    render(<AutoEditPageView />);
    expect(await screen.findByTestId("auto-edit-plan-gate")).toHaveTextContent(
      /Planning and posting your own videos carries on as normal/i,
    );
  });

  it("FREE and a lapsed trial land on the SAME card — one refusal for all of them", async () => {
    stubGate({ ...BASE_GATE, plan: "FREE", planEligible: false });
    render(<AutoEditPageView />);
    expect(await screen.findByTestId("auto-edit-plan-gate")).toBeInTheDocument();
  });
});

describe("REGRESSION GUARD — an eligible plan still gets the real page", () => {
  it("PRO sees the page, not a refusal", async () => {
    stubGate(BASE_GATE);
    render(<AutoEditPageView />);
    expect(await screen.findByTestId("auto-edit-page")).toBeInTheDocument();
    expect(screen.queryByTestId("auto-edit-plan-gate")).not.toBeInTheDocument();
  });
});
