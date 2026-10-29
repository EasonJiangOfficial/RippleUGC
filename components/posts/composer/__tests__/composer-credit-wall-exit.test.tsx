// @vitest-environment jsdom
/**
 * THE COMPOSER'S CREDIT WALL HAS A WAY OUT — the last unlinked one in the app.
 *
 * ═══ THE HOLE, AS THE TOP-UP LANE REPORTED IT ══════════════════════════════
 * Verbatim: *"The COMPOSER's own insufficient-credits refusal renders with NO
 * action at all."* When `assetsStepRefusal` returns `INSUFFICIENT_CREDITS` the
 * whole `assets` step collapses to that panel — the toggle and the uploader are
 * both gated on `refusal === null` — so a creator standing at the wall had
 * nothing to act on and only the sidebar to discover. Every other credit wall
 * in the product (the planner row slideout, /credits, the sidebar) already
 * routes to the packs page; this one did not.
 *
 * ═══ WHAT IS PINNED, AND WHY EACH ═══════════════════════════════════════════
 *   1. THE BUTTON EXISTS ON THE CREDIT BRANCH — and on NO OTHER. A plan
 *      upgrade, a spent trial subsidy and a missing reference video are all
 *      refusals that buying credits does not clear; selling on those would be
 *      selling the wrong thing.
 *
 *      ⚠️ CORRECTED 2026-08-14. This used to justify the trial branch with "a
 *      trialing creator usually still HOLDS credits, so an upsell there is
 *      untrue". That premise has been false since trials stopped holding
 *      credits at all. The ASSERTION is unchanged and still right, for the
 *      simpler reason: what unblocks a spent trial subsidy is a plan, not a
 *      top-up — and the trial branch now RENDERS that plan route (see
 *      components/plan/__tests__/refusal-reachability.test.tsx), so it is no
 *      longer an exitless panel either.
 *   2. IT GOES THROUGH `startCreditTopup`, NOT A HAND-ROLLED LINK. That module
 *      PREFLIGHTS `GET /api/credits/packs` and refuses to navigate when nothing
 *      is sellable — the dead-end it was written to delete. Asserted by
 *      observing the preflight, so a future `<a href="/credits">` fails here.
 *   3. THE PREFLIGHT'S REFUSAL REACHES THE CREATOR. A silent no-op button is
 *      the same dead end wearing a different coat.
 *   4. SPEC Q8 — no credit wording, and no button, for a plan outside the
 *      credit system. Structural rather than conditional: the shared predicate
 *      computes a shortfall of 0 when `creditMetered` is false, so the blocker
 *      cannot even be raised (lib/editor/ingredients.ts).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ComposerAssetsStep, assetsStepRefusal } from "@/components/posts/composer/ComposerAssetsStep";
import type { EditRequestGateDto } from "@/components/editing/edit-request-dto";
import { startCreditTopup } from "@/components/credits/start-topup";

const BROKE: EditRequestGateDto = {
  plan: "PRO",
  planEligible: true,
  creditMetered: true,
  balanceCredits: 1,
  requiredCredits: 4,
  accountStatus: "ACTIVE",
  trialEditsRemaining: null,
  // The month's included edits are spent, so the next one is paid.
  monthlyEditsRemaining: 0,
};

const BUTTON = "composer-assets-buy-credits";

function renderStep(
  over: Partial<React.ComponentProps<typeof ComposerAssetsStep>> = {},
) {
  return render(
    <ComposerAssetsStep
      gate={BROKE}
      hasReferenceVideo
      assets={[]}
      autoEdit={false}
      notes=""
      uploading={false}
      error={null}
      onPickFiles={vi.fn()}
      onRemove={vi.fn()}
      onToggleAutoEdit={vi.fn()}
      onNotesChange={vi.fn()}
      onBuyCredits={vi.fn()}
      {...over}
    />,
  );
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe("the refusal names the blocker, not just the prose", () => {
  // 2026-10-23 ruling: the over-limit wall's token is MONTHLY_EDIT_LIMIT (pinned interface 1).
  it("reports MONTHLY_EDIT_LIMIT as a token the panel can branch on", () => {
    // Matching on the title string would be a second, silent copy of the
    // refusal switch that a copy edit could break.
    const refusal = assetsStepRefusal({
      gate: BROKE,
      hasReferenceVideo: true,
      assetCount: 0,
    });
    expect(refusal?.reason).toBe("MONTHLY_EDIT_LIMIT");
  });
});

// 2026-10-23 ruling (minimal UI, no helper sentences): the over-limit wall is
// the one refusal message plus the buy action, with no detail or hint lines.
describe("the MONTHLY_EDIT_LIMIT wall says one thing", () => {
  it("shows the refusal message and the buy action, and no helper sentences", () => {
    renderStep();
    const notice = screen.getByTestId("composer-assets-refusal");
    expect(notice).toHaveTextContent("This month's edits are used. Buy a credit pack for more.");
    expect(screen.getByTestId(BUTTON)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Planning the post itself is free/);
    expect(document.body.textContent).not.toMatch(/Just press Continue/);
    expect(document.body.textContent).not.toMatch(/This send needs/);
    // The control still carries its reason for a screen reader.
    expect(screen.getByTestId("assets-auto-edit-locked")).toHaveClass("sr-only");
  });
});

describe("the button is on the CREDIT branch and no other", () => {
  it("renders when the creator is short of credits", () => {
    renderStep();
    expect(screen.getByTestId(BUTTON)).toBeTruthy();
  });

  it("does NOT render on PLAN_NOT_ELIGIBLE — that is an upgrade, not a top-up", () => {
    renderStep({
      gate: { ...BROKE, planEligible: false, balanceCredits: 500 },
    });
    expect(screen.getByText("Editing comes with Pro and Max.")).toBeTruthy();
    expect(screen.queryByTestId(BUTTON)).toBeNull();
  });

  // r1-NEW-1: a paused plan (limit 0) is told before it assembles anything,
  // with no buy button and no plan link (neither fixes it).
  it("does NOT render on EDITING_PAUSED, which says so instead of pricing the edit free", () => {
    const gate = { ...BROKE, balanceCredits: 0, monthlyEditsRemaining: null, editingPaused: true };
    expect(assetsStepRefusal({ gate, hasReferenceVideo: true, assetCount: 0 })?.reason).toBe(
      "EDITING_PAUSED",
    );
    renderStep({ gate });
    expect(screen.getByTestId("composer-assets-refusal").textContent).toContain(
      "Editing is paused right now.",
    );
    expect(screen.queryByTestId(BUTTON)).toBeNull();
    expect(screen.queryByRole("link", { name: /plan/i })).toBeNull();
  });

  it("does NOT render on TRIAL_EDIT_LIMIT — they usually still HOLD credits", () => {
    // Buying more would be both untrue and useless; the thing that unblocks
    // them is choosing a plan.
    renderStep({
      gate: { ...BROKE, balanceCredits: 500, trialEditsRemaining: 0 },
    });
    expect(screen.getByText(/edited videos are used up/)).toBeTruthy();
    expect(screen.queryByTestId(BUTTON)).toBeNull();
  });

  it("does NOT render on NO_REFERENCE_VIDEO — that is one step back", () => {
    renderStep({
      gate: { ...BROKE, balanceCredits: 500 },
      hasReferenceVideo: false,
    });
    expect(screen.getByText(/Pick a reference first/)).toBeTruthy();
    expect(screen.queryByTestId(BUTTON)).toBeNull();
  });

  it("does NOT render when the step is not refusing at all (guards the guard)", () => {
    renderStep({ gate: { ...BROKE, balanceCredits: 500 } });
    expect(screen.queryByTestId(BUTTON)).toBeNull();
  });

  it("is the CALLER'S to supply — the row slideout renders its own and passes none", () => {
    // PostEditRequestPanel already shows "Buy top-up credits" directly beneath
    // this step. Passing a handler there would stack the same action twice.
    renderStep({ onBuyCredits: undefined });
    expect(screen.getByText("This month's edits are used. Buy a credit pack for more.")).toBeTruthy();
    expect(screen.queryByTestId(BUTTON)).toBeNull();
  });
});

describe("SPEC Q8 — a plan outside the credit system sees neither", () => {
  it("no credit words and no button for a non-metered plan", () => {
    // `evaluateEditRequestReadiness` computes a shortfall of 0 when
    // `creditMetered` is false, so INSUFFICIENT_CREDITS is unreachable — the
    // guarantee is structural, not a condition in this component.
    const gate: EditRequestGateDto = {
      ...BROKE,
      creditMetered: false,
      balanceCredits: 0,
    };
    expect(
      assetsStepRefusal({ gate, hasReferenceVideo: true, assetCount: 0 }),
    ).toBeNull();
    renderStep({ gate });
    expect(screen.queryByTestId(BUTTON)).toBeNull();
  });
});

describe("it goes through startCreditTopup, never a bare link", () => {
  it("PREFLIGHTS GET /api/credits/packs before navigating", async () => {
    // The preflight is the whole point of the module: it refuses to walk a
    // creator to a page that can only say no. A hand-rolled <a href="/credits">
    // would make this assertion fail, which is why it observes the fetch rather
    // than the button's markup.
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ purchasable: true, packs: [{ id: "refill" }] }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    // jsdom refuses a real navigation; only the URL assignment matters.
    const assigned: string[] = [];
    Object.defineProperty(window, "location", {
      configurable: true,
      value: {
        get href() {
          return "";
        },
        set href(v: string) {
          assigned.push(v);
        },
      },
    });

    const res = await startCreditTopup("create");
    expect(res.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith("/api/credits/packs");
    expect(assigned[0]).toBe("/credits?from=create");
  });

  it("a refusal from the preflight is RETURNED so the caller can toast it", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ purchasable: true, packs: [] }),
      })),
    );
    const res = await startCreditTopup("create");
    expect(res).toMatchObject({ ok: false });
  });

  it("the button actually invokes the handler", async () => {
    const onBuyCredits = vi.fn();
    renderStep({ onBuyCredits });
    await userEvent.click(screen.getByTestId(BUTTON));
    expect(onBuyCredits).toHaveBeenCalledTimes(1);
  });
});
