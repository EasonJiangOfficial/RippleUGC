// @vitest-environment jsdom
/**
 * ⛳ THE COMPOSER'S ASSETS STEP — GREYED OUT, EXPLAINED, AND SKIPPABLE.
 *
 * Owner, 2026-08-15, verbatim: *"make sure lite auto-editing in any of the flows
 * is greyed out and shows that they need to upgrade and allows them to skip
 * it"*. Three requirements, and this file pins all three on this surface:
 *
 *   1. PRESENT BUT DISABLED — never hidden. The step used to render the toggle
 *      inside `{refusal === null && …}`, so a refused creator saw no control at
 *      all.
 *   2. THE REASON VISIBLE WITHOUT HOVER, plus a reachable upgrade action. A
 *      tooltip-only explanation does not exist on a phone.
 *   3. A WAY TO SKIP. A disabled control that also blocks Continue is a dead
 *      end, and this repo has shipped several.
 *
 * ⚠️ AND THE PAYING TIERS ARE PINNED TOO. The cheapest way to satisfy "greyed
 * out for LITE" is to grey it out for everyone; the PRO block below is what
 * makes that fail.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ComposerAssetsStep } from "@/components/posts/composer/ComposerAssetsStep";
import { canAdvance } from "@/lib/planner/composer-steps";
import type { EditRequestGateDto } from "@/components/editing/edit-request-dto";

afterEach(cleanup);

/** What `GET /api/editing/requests` reports for a PRO creator who can send. */
const PRO_GATE: EditRequestGateDto = {
  plan: "PRO",
  planEligible: true,
  creditMetered: true,
  balanceCredits: 100,
  requiredCredits: 4,
  accountStatus: "ACTIVE",
  trialEditsRemaining: null,
};

/**
 * LITE. `planEligible: false` because `isEditRequestEligiblePlan` is PRO/MAX/
 * ADMIN, and `creditMetered: false` because LITE is outside the credit system
 * entirely (lib/credits/plans.ts — there is deliberately no LITE allotment).
 */
const LITE_GATE: EditRequestGateDto = {
  ...PRO_GATE,
  plan: "LITE",
  planEligible: false,
  creditMetered: false,
  balanceCredits: 0,
};

function renderStep(
  gate: EditRequestGateDto,
  over: Partial<React.ComponentProps<typeof ComposerAssetsStep>> = {},
) {
  const onToggleAutoEdit = vi.fn();
  const utils = render(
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
      onToggleAutoEdit={onToggleAutoEdit}
      onNotesChange={vi.fn()}
      {...over}
    />,
  );
  return { ...utils, onToggleAutoEdit };
}

function toggle(): HTMLInputElement {
  return screen.getByTestId("composer-auto-edit-toggle") as HTMLInputElement;
}

describe("① LITE sees the control, DISABLED — it is never hidden", () => {
  it("renders the auto-edit block and the toggle, disabled and unchecked", () => {
    renderStep(LITE_GATE);
    expect(screen.getByTestId("composer-auto-edit-block")).toBeInTheDocument();
    expect(toggle()).toBeDisabled();
    expect(toggle().checked).toBe(false);
  });

  it("cannot be turned on — no consent is collected for a job that cannot be sent", async () => {
    // ⚠️ `userEvent`, NOT `fireEvent`. `fireEvent.click` dispatches the event
    // straight at the node and a jsdom checkbox flips even while `disabled`, so
    // this test PASSES against a toggle with no `disabled` attribute at all.
    // `userEvent` honours the attribute the way a browser does.
    const user = userEvent.setup();
    const { onToggleAutoEdit } = renderStep(LITE_GATE);
    await user.click(toggle());
    expect(onToggleAutoEdit).not.toHaveBeenCalled();
    expect(toggle().checked).toBe(false);
  });

  it("⚠️ a stale `autoEdit: true` still renders UNCHECKED", () => {
    // Reachable when a gate resolves after the creator has already ticked the
    // box. A ticked-but-dead box reads as "this is on" for a request the server
    // will refuse.
    renderStep(LITE_GATE, { autoEdit: true });
    expect(toggle().checked).toBe(false);
  });

  it("keeps the UPLOADER locked — only the toggle became visible-but-disabled", () => {
    renderStep(LITE_GATE);
    expect(
      screen.getByRole("button", { name: /Add images, clips or sound/i }),
    ).toBeDisabled();
  });
});

describe("② the reason is on the page, with a way to fix it", () => {
  it("names CREDITS as the reason, in plain words and without a hover", () => {
    renderStep(LITE_GATE);
    const notice = screen.getByTestId("composer-assets-refusal");
    expect(notice).toHaveTextContent(/Editing requests are on Pro and Max/i);
    expect(notice).toHaveTextContent(
      /costs 4 credits, and your plan doesn't include credits/i,
    );
    // No `title=` anywhere: a tooltip-only explanation is unreadable on a phone.
    expect(notice.querySelector("[title]")).toBeNull();
  });

  it("⛳ quotes the gate's number rather than a hardcoded 4", () => {
    // `EDIT` is 4 credits today (lib/credits/rates.ts). A literal here would go
    // stale silently the first time that table moves.
    renderStep({ ...LITE_GATE, requiredCredits: 9 });
    expect(screen.getByTestId("composer-assets-refusal")).toHaveTextContent(
      /costs 9 credits/i,
    );
  });

  it("carries a reachable upgrade action", () => {
    renderStep(LITE_GATE);
    const link = screen.getByTestId("composer-assets-refusal-action");
    expect(link).toHaveAttribute("href", "/pricing");
    expect(link).toHaveTextContent("Choose a plan");
  });

  it("explains the greying AT the greyed control, not only in the panel", () => {
    renderStep(LITE_GATE);
    expect(screen.getByTestId("assets-auto-edit-locked")).toHaveTextContent(
      /Not included in your plan yet/i,
    );
  });

  it("does NOT sell credits to a creator outside the credit system (Q8)", () => {
    // The top-up button belongs to INSUFFICIENT_CREDITS alone. LITE is not at a
    // zero balance — it is not metered at all, so a top-up would buy nothing.
    renderStep(LITE_GATE, { onBuyCredits: vi.fn() });
    expect(
      screen.queryByTestId("composer-assets-buy-credits"),
    ).not.toBeInTheDocument();
  });
});

describe("③ THE SKIP PATH — the step is finishable without an editor", () => {
  it("says so on screen", () => {
    renderStep(LITE_GATE);
    expect(screen.getByTestId("composer-assets-refusal")).toHaveTextContent(
      /You can still plan this post/i,
    );
    expect(screen.getByTestId("assets-auto-edit-locked")).toHaveTextContent(
      /You can still finish this post without an editor/i,
    );
  });

  it("⛳ AND THE ADVANCE PREDICATE AGREES — a button that exists is not proof", () => {
    // The state a LITE creator is actually in on this step: the toggle cannot be
    // ticked and the uploader is locked, so OFF + empty, which `canAdvance`
    // treats as agreement. This is the assertion that rules out the dead end.
    expect(
      canAdvance("clips", {
        campaignId: "c1",
        videoId: null,
        caption: "",
        accountIds: [],
        scheduledAt: "",
        autoEdit: false,
        assetCount: 0,
        settingsGaps: [],
      }),
    ).toBe(true);
  });
});

describe("④ REGRESSION GUARD — the paying tiers are untouched", () => {
  it("PRO gets a LIVE toggle, no refusal and no locked note", async () => {
    const user = userEvent.setup();
    const { onToggleAutoEdit } = renderStep(PRO_GATE);
    expect(toggle()).toBeEnabled();
    await user.click(toggle());
    expect(onToggleAutoEdit).toHaveBeenCalledWith(true);
    expect(
      screen.queryByTestId("composer-assets-refusal"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("assets-auto-edit-locked"),
    ).not.toBeInTheDocument();
  });

  it("uses the current gate price and keeps the unclaimed refund window", () => {
    renderStep({ ...PRO_GATE, requiredCredits: 1 });
    const block = screen.getByTestId("composer-auto-edit-block");
    expect(block).toHaveTextContent("Sending to editors costs 1 credit. Planning itself is free.");
    expect(block).not.toHaveTextContent("when the post is scheduled");
    expect(block).toHaveTextContent("If no editor takes it within 24 hours, it is cancelled and your credits come back.");
  });

  it("MAX sees the send-time credit price, not a scheduling charge", () => {
    renderStep({ ...PRO_GATE, plan: "MAX" });
    expect(toggle()).toBeEnabled();
    expect(screen.getByTestId("composer-auto-edit-block")).toHaveTextContent(
      /Sending to editors costs 4 credits\. Planning itself is free\./i,
    );
  });
});

describe("⑤ A TRIAL-FUNDED CREATOR IS JUDGED ON THE TRIAL, NOT ON `plan`", () => {
  it("explains a request larger than the remaining trial allowance without calling the trial exhausted or the plan ineligible", () => {
    renderStep({ ...PRO_GATE, plan: "MAX", creditMetered: false, balanceCredits: 0, trialEditsRemaining: 1 }, {
      autoEdit: true, videoCount: 2, onVideoCountChange: vi.fn(),
    });
    const refusal = screen.getByTestId("composer-assets-refusal");
    expect(refusal).toHaveTextContent(/2 finished videos.*1.*remaining/i);
    expect(refusal).not.toHaveTextContent(/used up|not included in your plan/i);
    expect(screen.getByTestId("assets-auto-edit-locked")).not.toHaveTextContent(/not included in your plan/i);
    expect(screen.getByLabelText("Finished videos requested")).toBeInTheDocument();
    expect(screen.queryByTestId("composer-assets-refusal-action")).toBeNull();
  });
  /**
   * A trialing creator's STORED plan is MAX. Reading the plan alone would treat
   * a spent trial as a paying MAX account and hand them a live toggle for edits
   * `assertTrialEditBudget` would then refuse.
   */
  it("a SPENT trial is refused — disabled toggle, and a plan to choose", () => {
    renderStep({
      ...PRO_GATE,
      plan: "MAX",
      creditMetered: false,
      balanceCredits: 0,
      trialEditsRemaining: 0,
    });
    expect(toggle()).toBeDisabled();
    expect(screen.getByTestId("composer-assets-refusal")).toHaveTextContent(
      /used up/i,
    );
    expect(
      screen.getByTestId("composer-assets-refusal-action"),
    ).toHaveAttribute("href", "/pricing");
  });

  it("a trial with edits LEFT keeps its live toggle", () => {
    renderStep({
      ...PRO_GATE,
      plan: "MAX",
      creditMetered: false,
      balanceCredits: 0,
      trialEditsRemaining: 2,
    });
    expect(toggle()).toBeEnabled();
    // …and no credit sentence, because a trial is not metered either.
    expect(
      screen.getByTestId("composer-auto-edit-block"),
    ).not.toHaveTextContent(/Costs \d+ credit/i);
  });
});
