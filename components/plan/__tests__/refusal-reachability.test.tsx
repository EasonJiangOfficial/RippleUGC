// @vitest-environment jsdom
/**
 * EVERY PLAN REFUSAL HAS A REACHABLE NEXT ACTION.
 *
 * ═══ THE HOLE ══════════════════════════════════════════════════════════════
 * `upgradeRequired: true` is returned by six creation routes — POST /api/posts,
 * POST /api/posts/batch-plan, PATCH /api/posts/[id], POST /api/campaigns, POST
 * /api/campaigns/connect, POST /api/invites/[token]/accept — and was consumed
 * by exactly ONE production component (the join wizard's PLAN_CAP screen).
 * `nextHref`, sent by the accounts gate, was consumed by none. Everywhere else
 * the refusal landed as a four-second toast or a line of inert grey text: the
 * creator was told to upgrade and given nothing to press.
 *
 * ═══ WHAT IS PINNED ════════════════════════════════════════════════════════
 * That the SHARED renderer turns an action into a real anchor, and that the
 * composer's assets step carries one on both entitlement branches, not only on
 * the credit branch.
 *
 * ⚠️ The refusal used to REPLACE the whole step (the toggle and the uploader
 * were gone while it rendered), which is why a missing exit there was a hard
 * stop. Since 2026-08-15 the toggle stays on screen, disabled — see
 * components/posts/composer/__tests__/lite-editing-greyed-out.test.tsx. The exit
 * asserted below matters just as much: the panel is still the only thing on the
 * step that can send a creator anywhere.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

import { PlanRefusalNotice } from "@/components/plan/PlanRefusalNotice";
import { planRefusalAction } from "@/lib/plan/refusal-action";
import { ComposerAssetsStep } from "@/components/posts/composer/ComposerAssetsStep";
import type { EditRequestGateDto } from "@/components/editing/edit-request-dto";

afterEach(cleanup);

describe("PlanRefusalNotice renders a REAL route, not a sentence", () => {
  it("emits a navigable anchor for the action it is given", () => {
    render(
      <PlanRefusalNotice
        title="Campaign limit reached."
        action={planRefusalAction({ upgradeRequired: true })}
      />,
    );
    const link = screen.getByTestId("plan-refusal-notice-action");
    expect(link).toHaveAttribute("href", "/pricing");
    expect(link).toHaveTextContent("Choose a plan");
  });

  it("carries the route the SERVER named when it names one", () => {
    render(
      <PlanRefusalNotice
        title="You need a campaign with a connected account."
        action={planRefusalAction({
          code: "NO_LINKED_ACCOUNT_CAMPAIGN",
          nextHref: "/campaigns",
        })}
      />,
    );
    expect(screen.getByTestId("plan-refusal-notice-action")).toHaveAttribute(
      "href",
      "/campaigns",
    );
  });

  it("renders NO action when the refusal names none — a fake exit is worse", () => {
    render(<PlanRefusalNotice title="Invalid JSON" action={null} />);
    expect(
      screen.queryByTestId("plan-refusal-notice-action"),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Invalid JSON")).toBeInTheDocument();
  });

  it("is NOT colour-alone: the status word is present as text", () => {
    // The dot carries the hue; the label carries the meaning. Greyscale, a
    // screen reader and a colour-blind read all get the same information.
    render(<PlanRefusalNotice title="Blocked" action={null} />);
    expect(screen.getByText("Plan required")).toBeInTheDocument();
  });

  it("announces itself as a status region rather than rendering silently", () => {
    render(<PlanRefusalNotice title="Blocked" action={null} />);
    expect(screen.getByRole("status")).toBeInTheDocument();
  });
});

// ─── The composer's assets step: the refusal panel, and the exit it carries ──

const GATE: EditRequestGateDto = {
  plan: "PRO",
  planEligible: true,
  creditMetered: true,
  balanceCredits: 1,
  requiredCredits: 4,
  accountStatus: "ACTIVE",
  trialEditsRemaining: null,
  // 2026-10-23 ruling: Pro and Max include monthly edits. 0 left = this edit is
  // paid, so the 1-credit balance is the over-limit wall.
  monthlyEditsRemaining: 0,
};

function renderStep(gate: EditRequestGateDto, onBuyCredits?: () => void) {
  return render(
    <ComposerAssetsStep
      gate={gate}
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
      onBuyCredits={onBuyCredits}
    />,
  );
}

describe("the assets step's entitlement refusals are no longer dead ends", () => {
  it("TRIAL_EDIT_LIMIT — the trial's subsidised edits are spent — offers a plan", () => {
    // The refusal the report named: it printed "Choose a plan to keep sending
    // material to the editors" with no button anywhere on the screen.
    renderStep({
      ...GATE,
      plan: "MAX",
      creditMetered: false,
      balanceCredits: 0,
      trialEditsRemaining: 0,
    });
    const link = screen.getByTestId("composer-assets-refusal-action");
    expect(link).toHaveAttribute("href", "/pricing");
  });

  it("PLAN_NOT_ELIGIBLE — a LITE creator — offers a plan too", () => {
    renderStep({ ...GATE, plan: "LITE", planEligible: false, creditMetered: false });
    expect(
      screen.getByTestId("composer-assets-refusal-action"),
    ).toHaveAttribute("href", "/pricing");
  });

  it("MONTHLY_EDIT_LIMIT keeps its top-up button and does NOT sell a plan", () => {
    // Buying a plan does not clear a credit shortfall; buying credits does.
    renderStep(GATE, vi.fn());
    expect(
      screen.getByTestId("composer-assets-buy-credits"),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("composer-assets-refusal-action"),
    ).not.toBeInTheDocument();
  });

  it("NO_REFERENCE_VIDEO sells nothing — it is one step back, not an upgrade", () => {
    render(
      <ComposerAssetsStep
        // Credits deliberately SUFFICIENT: the server reports the plan before
        // credits and credits before assembly, so a shortfall would mask the
        // blocker this test is about.
        gate={{ ...GATE, balanceCredits: 99 }}
        hasReferenceVideo={false}
        assets={[]}
        autoEdit={false}
        notes=""
        uploading={false}
        error={null}
        onPickFiles={vi.fn()}
        onRemove={vi.fn()}
        onToggleAutoEdit={vi.fn()}
        onNotesChange={vi.fn()}
      />,
    );
    expect(
      screen.queryByTestId("composer-assets-refusal-action"),
    ).not.toBeInTheDocument();
    expect(screen.getByText("One step back")).toBeInTheDocument();
  });
});
