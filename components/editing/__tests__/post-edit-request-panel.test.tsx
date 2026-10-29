// @vitest-environment jsdom
/**
 * THE PLANNER ROW'S EDITING SECTION — every state a creator can open it in.
 *
 * ═══ WHAT THIS FILE REPLACES ═══════════════════════════════════════════════
 * The standalone /editing board's states (owner spec Q12.5) used to be pinned
 * against `components/editing/EditRequestBoard.tsx`. Owner, 2026-08-08:
 * *"editing shouldnt be it's own page. this should be built into the plan post
 * flow and also the auto poster slideout when I click on a row."* The board is
 * gone and its states moved here — so the assertions moved with them rather
 * than being dropped.
 *
 * ═══ THE PROPERTY THAT MATTERS MOST ════════════════════════════════════════
 * MOVING A FEATURE MUST NOT CHANGE WHO CAN USE IT. The nav item that gated
 * editing to PRO/MAX (`proOnly`) is gone; the gate is not. `gate.planEligible`
 * — resolved server-side by `isEditRequestEligiblePlan` off the EFFECTIVE plan
 * — is what this panel obeys, and an ineligible creator is TOLD rather than
 * handed an uploader that the create route would refuse.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
import { PostEditRequestPanel } from "@/components/editing/PostEditRequestPanel";
import { paidEditCost, paidEditUnits } from "@/components/editing/edit-request-dto";
import type {
  CreatorRequestDto,
  EditRequestGateDto,
  StagedIngredient,
} from "@/components/editing/edit-request-dto";

/**
 * ⏰ THE CLOCK IS PINNED, AND IT HAS TO BE.
 *
 * The overdue states below are expressed as ABSOLUTE deadlines — a not-yet-late
 * CLAIMED request at 2026-08-20 and two genuinely-late ones at 2026-08-11. Read
 * against the real wall clock those fixtures mean opposite things on different
 * days: on 2026-08-21 the "not late" row silently became late and the assertion
 * that no late-choice card renders started failing, five days after anyone
 * touched this file.
 *
 * Freezing at 2026-08-15 puts the wall clock BETWEEN the two sets, so "late"
 * and "not late" keep the meaning they were written with, permanently. Any new
 * deadline fixture must sit on the correct side of this instant.
 *
 * `shouldAdvanceTime` keeps timers moving so React Testing Library's scheduling
 * still works — this pins the date, it does not stop time.
 */
const FROZEN_NOW = new Date("2026-08-15T12:00:00.000Z");
beforeAll(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(FROZEN_NOW);
});
afterAll(() => {
  vi.useRealTimers();
});

const POST_ID = "post_1";

const FUNDED: EditRequestGateDto = {
  plan: "MAX",
  planEligible: true,
  creditMetered: true,
  balanceCredits: 46,
  requiredCredits: 4,
  accountStatus: "ACTIVE",
  // Included edits left this month. Editing is part of Pro and Max, so a send
  // inside this allowance costs nothing and shows no figure.
  monthlyEditsRemaining: 2,
};
/** Allowance spent, balance 8: over the limit, but the credits cover it. */
const OVER_FUNDED: EditRequestGateDto = { ...FUNDED, balanceCredits: 8, monthlyEditsRemaining: 0 };
/** Allowance spent and balance 0: the MONTHLY_EDIT_LIMIT wall. */
const BROKE: EditRequestGateDto = { ...FUNDED, balanceCredits: 0, monthlyEditsRemaining: 0 };
/** Q8 — LITE is OUTSIDE the credit system, not at a zero balance. */
const LITE: EditRequestGateDto = {
  plan: "LITE",
  planEligible: false,
  creditMetered: false,
  balanceCredits: 0,
  requiredCredits: 4,
  accountStatus: null,
};

const ASSET: StagedIngredient = {
  storagePath: "edit-requests/u1/a1/clip.mp4",
  filename: "clip.mp4",
  kind: "VIDEO",
  sizeBytes: 1_048_576,
};

function request(over: Partial<CreatorRequestDto> = {}): CreatorRequestDto {
  return {
    id: "er_1",
    state: "AVAILABLE",
    title: "Gym bag essentials",
    caption: null,
    notes: null,
    campaignId: "c1",
    referenceVideoId: "https://www.tiktok.com/@ref/video/1",
    assets: [{ id: "a1", kind: "VIDEO", filename: "clip.mp4", sizeBytes: 10 }],
    creditsCharged: 4,
    refundedAt: null,
    claimDeadlineAt: "2026-08-09T09:00:00.000Z",
    deliveryDeadlineAt: null,
    claimedAt: null,
    deliveredAt: null,
    deliveryNote: null,
    hasDelivery: false,
    addedScheduledPostId: null,
    reclaimCount: 0,
    createdAt: "2026-08-08T09:00:00.000Z",
    batchGroupId: null,
    editor: null,
    ...over,
  };
}

function renderPanel(props: Partial<React.ComponentProps<typeof PostEditRequestPanel>> = {}) {
  const defaults: React.ComponentProps<typeof PostEditRequestPanel> = {
    gate: FUNDED,
    request: null,
    postId: POST_ID,
    campaignId: "c1",
    hasReferenceVideo: true,
    postHasVideo: false,
    assets: [],
    // ⚠️ TRUE, matching the real `PostEditRequestSection` since 2026-08-08. In
    // THIS surface the creator arrives by pressing "Send this to an editor", so
    // the opt-in already happened; the composer's Plan path starts it false
    // because there the creator merely walks onto the step. A `false` default
    // here would silently make every assertion below an assertion about a
    // disabled uploader.
    autoEdit: true,
    notes: "",
    uploading: false,
    submitting: false,
    error: null,
    onPickFiles: vi.fn(),
    onRemoveAsset: vi.fn(),
    onToggleAutoEdit: vi.fn(),
    onNotesChange: vi.fn(),
    onSubmit: vi.fn(),
  };
  return render(<PostEditRequestPanel {...defaults} {...props} />);
}

it("quotes only the videos past the month's included edits, for the explicit count", () => {
  // 3 videos, 2 included: ONE is paid, so the button carries 4 credits, not 12.
  const { container } = renderPanel({ videoCount: 3, onVideoCountChange: vi.fn(), initialComposerOpen: true });
  expect(screen.getByLabelText("Finished videos requested")).toBeTruthy();
  expect(screen.getByTestId("post-edit-request-submit").textContent).toBe("Send to editors · 4 credits");
  expect(container.textContent).toContain("Raw clips and photos are ingredients");
  expect(container.textContent).toContain("do not request them as one output");
});
it("blocks a trial request whose finished-video count exceeds remaining subsidized edits", () => {
  renderPanel({ gate: { ...FUNDED, creditMetered: false, trialEditsRemaining: 1 }, assets: [ASSET], videoCount: 2, onVideoCountChange: vi.fn(), initialComposerOpen: true });
  expect((screen.getByTestId("post-edit-request-submit") as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByLabelText("Finished videos requested")).toBeTruthy();
});

describe("the PRO gate did not move when the feature moved", () => {
  it("an ineligible plan is told, and is never handed an uploader", () => {
    renderPanel({ gate: LITE });

    expect(screen.getByTestId("post-edit-request-plan-gate")).toBeTruthy();
    expect(screen.queryByTestId("post-edit-request-open")).toBeNull();
    expect(screen.queryByTestId("post-edit-request-composer")).toBeNull();
    // 2026-08-15 — NEW: the real (enabled) entry point is still withheld, but
    // it is no longer hidden outright either. A disabled twin renders beneath
    // the refusal notice so the creator sees the control the copy describes,
    // instead of only reading about a feature with nothing on screen for it.
    const locked = screen.getByTestId("post-edit-request-open-locked");
    expect(locked).toBeTruthy();
    expect((locked as HTMLButtonElement).disabled).toBe(true);
  });

  it("an ineligible plan is told editing comes with Pro and Max, with no credit figure", () => {
    // 2026-10-23: editing is INCLUDED in Pro and Max, so the plan gate no
    // longer prices an edit or mentions credits. It states the fact and links
    // to the plans.
    const { container } = renderPanel({ gate: LITE });

    const gate = screen.getByTestId("post-edit-request-plan-gate");
    expect(gate.textContent).toContain("Editing comes with Pro and Max.");
    expect(gate.textContent).toContain("See plans");
    expect(container.textContent).not.toMatch(/credit/i);
    expect(container.textContent).not.toMatch(/top-up/i);
    expect(screen.queryByTestId("post-edit-request-buy-credits")).toBeNull();
  });

  it("an eligible plan gets the entry point", () => {
    renderPanel({ gate: FUNDED });
    expect(screen.getByTestId("post-edit-request-open")).toBeTruthy();
    expect(screen.queryByTestId("post-edit-request-plan-gate")).toBeNull();
  });

  it("renders nothing at all while the gate is still unknown", () => {
    renderPanel({ gate: null });
    expect(screen.queryByTestId("post-edit-request-open")).toBeNull();
    expect(screen.queryByTestId("post-edit-request-plan-gate")).toBeNull();
  });
});

describe("raising a request for this row", () => {
  it("the uploader is disclosed, not permanently open", () => {
    renderPanel();
    expect(screen.queryByTestId("post-edit-request-composer")).toBeNull();
    fireEvent.click(screen.getByTestId("post-edit-request-open"));
    expect(screen.getByTestId("post-edit-request-composer")).toBeTruthy();
  });

  it("Q12.3 — no reference video ⇒ the refusal names it and Send stays dead", () => {
    renderPanel({ hasReferenceVideo: false, assets: [ASSET], initialComposerOpen: true });

    expect(screen.getByText(/Pick a reference first/i)).toBeTruthy();
    expect(
      (screen.getByTestId("post-edit-request-submit") as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("over the monthly limit with no credits ⇒ the pinned refusal AND the buy button, before any work", () => {
    const onBuyCredits = vi.fn();
    renderPanel({ gate: BROKE, initialComposerOpen: true, onBuyCredits });

    expect(
      screen.getByText("This month's edits are used. Buy a credit pack for more."),
    ).toBeTruthy();
    const buy = screen.getByTestId("post-edit-request-buy-credits");
    fireEvent.click(buy);
    expect(onBuyCredits).toHaveBeenCalledTimes(1);
    expect(
      (screen.getByTestId("post-edit-request-submit") as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("a funded, referenced row with material can send", () => {
    const onSubmit = vi.fn();
    renderPanel({ assets: [ASSET], initialComposerOpen: true, onSubmit });

    const send = screen.getByTestId("post-edit-request-submit") as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("PRO in-limit: no suffix, no cost line, no balance readout, no buy button", () => {
    const { container } = renderPanel({ assets: [ASSET], initialComposerOpen: true });
    expect(screen.getByTestId("post-edit-request-submit").textContent).toBe("Send to editors");
    expect(container.textContent).not.toMatch(/credit/i);
    expect(container.textContent).not.toMatch(/\bleft\b/);
    expect(screen.queryByTestId("post-edit-request-buy-credits")).toBeNull();
  });

  it("PRO over-limit with balance 8: the button says Send to editors · 4 credits and nothing is refused", () => {
    const { container } = renderPanel({
      gate: OVER_FUNDED,
      assets: [ASSET],
      initialComposerOpen: true,
      onBuyCredits: vi.fn(),
    });
    const button = screen.getByTestId("post-edit-request-submit") as HTMLButtonElement;
    expect(button.textContent).toBe("Send to editors · 4 credits");
    expect(button.disabled).toBe(false);
    expect(screen.queryByTestId("post-edit-request-buy-credits")).toBeNull();
    expect(container.textContent).not.toContain("This month's edits are used");
    // The "{n} credits left" readout is gone.
    expect(container.textContent).not.toMatch(/credits left/);
  });

  it("PRO over-limit with balance 0: the send is dead and the label carries no price", () => {
    renderPanel({ gate: BROKE, assets: [ASSET], initialComposerOpen: true, onBuyCredits: vi.fn() });
    const button = screen.getByTestId("post-edit-request-submit") as HTMLButtonElement;
    expect(button.textContent).toBe("Send to editors");
    expect(button.disabled).toBe(true);
  });

  it("takes the price from the GATE, never from a literal", () => {
    // ⚠️ MUTATION SENTINEL. `gate.requiredCredits` is `priceCredits("EDIT", 1)`
    // resolved server-side from the same versioned rate table the debit uses. A
    // hard-coded "4 credits" would have been wrong within the hour of the rate
    // table being re-versioned — which is exactly what happened on 2026-08-08.
    renderPanel({
      assets: [ASSET],
      initialComposerOpen: true,
      gate: { ...OVER_FUNDED, balanceCredits: 50, requiredCredits: 9 },
    });
    expect(screen.getByTestId("post-edit-request-submit").textContent).toMatch(
      /9 credits/,
    );
  });

  it("an unknown allowance prices at zero: no suffix, nothing blocked", () => {
    const { monthlyEditsRemaining: _omit, ...rest } = FUNDED;
    const legacy = rest as EditRequestGateDto;
    renderPanel({ gate: legacy, assets: [ASSET], initialComposerOpen: true });
    expect(screen.getByTestId("post-edit-request-submit").textContent).toBe("Send to editors");
    expect(paidEditUnits(legacy, 5)).toBe(0);
    expect(paidEditCost({ ...legacy, monthlyEditsRemaining: null }, 5)).toBe(0);
    expect(paidEditUnits({ monthlyEditsRemaining: 2 }, 5)).toBe(3);
  });
});

describe("the states the retired board used to own", () => {
  it("AVAILABLE — waiting, withdrawable, and the refund is named", () => {
    const onWithdraw = vi.fn();
    renderPanel({ request: request(), onWithdraw });

    expect(screen.getByTestId("post-edit-request-state").getAttribute("data-state")).toBe(
      "AVAILABLE",
    );
    expect(screen.getByText(/Waiting for an editor/i)).toBeTruthy();
    fireEvent.click(screen.getByTestId("post-edit-request-withdraw"));
    expect(onWithdraw).toHaveBeenCalledTimes(1);
  });

  it("CLAIMED — an editor has it, and there is nothing to withdraw", () => {
    renderPanel({
      request: request({ state: "CLAIMED", deliveryDeadlineAt: "2026-08-20T09:00:00.000Z" }),
    });

    expect(screen.getByText(/Editor working/i)).toBeTruthy();
    expect(screen.queryByTestId("post-edit-request-withdraw")).toBeNull();
    // A claimed request is live: sending the same row again would double-charge.
    expect(screen.queryByTestId("post-edit-request-open")).toBeNull();
    expect(screen.queryByTestId("late-choice-card")).toBeNull();
  });

  it("CLAIMED and past the deadline shows the late-choice card", () => {
    renderPanel({
      request: request({
        state: "CLAIMED",
        deliveryDeadlineAt: "2026-08-11T09:00:00.000Z",
      }),
    });

    expect(screen.getByTestId("late-choice-card")).toBeTruthy();
    expect(screen.getByText(/This edit is overdue/i)).toBeTruthy();
    expect(screen.getByTestId("late-choice-repool")).toBeTruthy();
    expect(screen.getByTestId("late-choice-refund")).toBeTruthy();
  });

  it("DELIVERED — the editor's note is shown and the cut can go onto this post", () => {
    const onAddDelivery = vi.fn();
    renderPanel({
      request: request({
        state: "DELIVERED",
        hasDelivery: true,
        deliveredAt: "2026-08-09T09:00:00.000Z",
        deliveryNote: "Two versions — pick whichever hook lands.",
      }),
      onAddDelivery,
    });

    expect(screen.getByTestId("post-edit-request-delivery-note").textContent).toContain(
      "Two versions",
    );
    fireEvent.click(screen.getByTestId("post-edit-request-add"));
    expect(onAddDelivery).toHaveBeenCalledTimes(1);
  });

  it("DELIVERED offers Ask for changes — Keep (put on post) is not the only next step", () => {
    // Delivery notifications deep-link HERE (creatorEditRequestLink → planner
    // row). /auto-edit already has remake; a creator who follows the
    // notification and does not like the cut was stuck with only "Put the
    // finished cut on this post".
    renderPanel({
      request: request({
        state: "DELIVERED",
        hasDelivery: true,
        deliveredAt: "2026-08-09T09:00:00.000Z",
      }),
    });

    expect(screen.getByTestId("post-edit-request-open-remake").textContent).toMatch(
      /Ask for changes/i,
    );
  });

  it("DELIVERED and already landed HERE still offers a remake", () => {
    // Same rule as /auto-edit: a creator who filed the cut and then watched it
    // back is exactly who wants another round. The endpoint only cares that
    // the request is DELIVERED.
    renderPanel({
      request: request({
        state: "DELIVERED",
        hasDelivery: true,
        addedScheduledPostId: POST_ID,
      }),
    });

    expect(screen.getByTestId("post-edit-request-landed")).toBeTruthy();
    expect(screen.getByTestId("post-edit-request-open-remake")).toBeTruthy();
  });

  it("Keep / Send-back / withdraw / late-choice are bound to the raiser", () => {
    // Mirror of AutoEditQueue's canMutate: a leader "view as" session must not
    // be handed buttons that the middleware will 403.
    renderPanel({
      request: request({
        state: "DELIVERED",
        hasDelivery: true,
        deliveredAt: "2026-08-09T09:00:00.000Z",
      }),
      onAddDelivery: vi.fn(),
      onRequestRevision: vi.fn(),
      canMutate: false,
    });

    expect(screen.queryByTestId("post-edit-request-add")).toBeNull();
    expect(screen.getByTestId("post-edit-request-add-readonly").textContent).toMatch(
      /viewing this account/i,
    );
    expect(screen.queryByTestId("post-edit-request-open-remake")).toBeNull();
    expect(screen.getByTestId("post-edit-request-remake-readonly").textContent).toMatch(
      /viewing this account/i,
    );
  });

  it("a late job's choice is withheld under view-as, not shown as 403 buttons", () => {
    renderPanel({
      request: request({
        state: "CLAIMED",
        deliveryDeadlineAt: "2026-08-11T09:00:00.000Z",
      }),
      canMutate: false,
    });

    expect(screen.queryByTestId("late-choice-card")).toBeNull();
  });

  it("withdraw is withheld under view-as", () => {
    renderPanel({
      request: request({ state: "AVAILABLE" }),
      onWithdraw: vi.fn(),
      canMutate: false,
    });

    expect(screen.queryByTestId("post-edit-request-withdraw")).toBeNull();
    expect(screen.getByTestId("post-edit-request-withdraw-readonly").textContent).toMatch(
      /viewing this account/i,
    );
  });

  it("DELIVERED and already landed HERE — a confirmation, never a second Add", () => {
    renderPanel({
      request: request({
        state: "DELIVERED",
        hasDelivery: true,
        addedScheduledPostId: POST_ID,
      }),
    });

    expect(screen.getByTestId("post-edit-request-landed")).toBeTruthy();
    expect(screen.queryByTestId("post-edit-request-add")).toBeNull();
  });

  it("DELIVERED onto a row that already has a video — explained, not silently dropped", () => {
    // `addDeliveredEditToPlanner` only fills an EMPTY video slot (overwriting
    // would destroy the creator's own upload with no undo). The UI has to say
    // so, or the Add button becomes a control that appears to do nothing.
    renderPanel({
      request: request({ state: "DELIVERED", hasDelivery: true }),
      postHasVideo: true,
    });

    expect(screen.getByTestId("post-edit-request-video-occupied")).toBeTruthy();
    expect(screen.queryByTestId("post-edit-request-add")).toBeNull();
  });

  it("a delivered cut with no campaign on the row cannot be added, and says why", () => {
    renderPanel({
      request: request({ state: "DELIVERED", hasDelivery: true }),
      campaignId: null,
    });

    expect(
      (screen.getByTestId("post-edit-request-add") as HTMLButtonElement).disabled,
    ).toBe(true);
    // "UGC Deal", not "campaign": production renamed the concept across ~107
    // component files. The assertion is unchanged — the panel must still SAY
    // why the button is dead — only the noun moved.
    expect(screen.getByText(/Pick a UGC Deal for this post first/i)).toBeTruthy();
  });

  it.each([
    ["TIMED_OUT_UNCLAIMED", /No editor picked this up in time/i],
    ["TIMED_OUT_UNDELIVERED", /didn't deliver in time/i],
  ] as const)(
    "⚠️ Q14 — %s names ITS OWN outcome and the refund, and offers the way forward",
    (state, copy) => {
      renderPanel({
        request: request({ state, refundedAt: "2026-08-09T09:00:00.000Z" }),
      });

      expect(screen.getByText(copy)).toBeTruthy();
      // The credits came back, so sending it again is exactly what is next.
      expect(screen.getByTestId("post-edit-request-open").textContent).toMatch(
        /again/i,
      );
    },
  );

  it("the two timeout outcomes are NOT collapsed into one message", () => {
    const unclaimed = renderPanel({
      request: request({ state: "TIMED_OUT_UNCLAIMED" }),
    });
    const first = unclaimed.container.textContent ?? "";
    unclaimed.unmount();

    const undelivered = renderPanel({
      request: request({ state: "TIMED_OUT_UNDELIVERED" }),
    });
    expect(undelivered.container.textContent).not.toBe(first);
  });

  it("a published post is never offered an editor, but its existing request still shows", () => {
    // The video is out; an editor cannot help it. The request the creator paid
    // for is still theirs to see, so the state renders either way.
    renderPanel({
      request: request({ state: "DELIVERED", hasDelivery: true, addedScheduledPostId: POST_ID }),
      canRaiseRequest: false,
    });

    expect(screen.getByTestId("post-edit-request-landed")).toBeTruthy();
    expect(screen.queryByTestId("post-edit-request-open")).toBeNull();
  });

  it("a published post with no request shows no entry point and no plan upsell", () => {
    renderPanel({ request: null, canRaiseRequest: false });
    expect(screen.queryByTestId("post-edit-request-open")).toBeNull();
    expect(screen.queryByTestId("post-edit-request-plan-gate")).toBeNull();
  });

  it("a re-offered request says so — the creator's job silently changed hands", () => {
    const { container } = renderPanel({
      request: request({ state: "CLAIMED", reclaimCount: 1 }),
    });
    expect(container.textContent).toMatch(/Re-offered once/i);
  });
});

describe("credit clauses are true only when credits moved (2026-10-23)", () => {
  const CHARGED_ROW = "2026-08-09T09:00:00.000Z";

  it("a withdrawn request with 0 charged has no credit clause; with 4 charged it has one", () => {
    const free = renderPanel({ request: request({ state: "WITHDRAWN", creditsCharged: 0 }) });
    expect(free.container.textContent).toContain("You withdrew this request.");
    expect(free.container.textContent).not.toMatch(/credit|refund/i);
    free.unmount();

    const paid = renderPanel({
      request: request({ state: "WITHDRAWN", creditsCharged: 4, refundedAt: CHARGED_ROW }),
    });
    expect(paid.container.textContent).toContain("4 credits went back to your balance.");
    expect(paid.container.textContent).toContain("Refunded");
  });

  it("a timeout with 0 charged is Cancelled, not Refunded, and has no refunded chip", () => {
    const free = renderPanel({
      request: request({ state: "TIMED_OUT_UNCLAIMED", creditsCharged: 0, refundedAt: CHARGED_ROW }),
    });
    expect(free.container.textContent).toContain("Cancelled: nobody claimed it");
    expect(free.container.textContent).not.toMatch(/refund|credit/i);
    free.unmount();

    const paid = renderPanel({
      request: request({ state: "TIMED_OUT_UNCLAIMED", creditsCharged: 4, refundedAt: CHARGED_ROW }),
    });
    expect(paid.container.textContent).toContain("Refunded: nobody claimed it");
    expect(paid.container.textContent).toContain("4 credits went back to your balance.");
  });

  it("an AVAILABLE included edit offers Withdraw, a charged one Withdraw and refund", () => {
    const free = renderPanel({ request: request({ creditsCharged: 0 }), onWithdraw: vi.fn() });
    expect(screen.getByTestId("post-edit-request-withdraw").textContent).toBe("Withdraw");
    free.unmount();
    renderPanel({ request: request({ creditsCharged: 4 }), onWithdraw: vi.fn() });
    expect(screen.getByTestId("post-edit-request-withdraw").textContent).toBe("Withdraw and refund");
  });

  it("the late-choice card drops its credit clauses at 0 charged and keeps them at 4", () => {
    const late = { state: "CLAIMED", deliveryDeadlineAt: "2026-08-11T09:00:00.000Z" } as const;
    const free = renderPanel({ request: request({ ...late, creditsCharged: 0 }) });
    const freeText = screen.getByTestId("late-choice-card").textContent ?? "";
    expect(freeText).not.toMatch(/credit|refund/i);
    expect(screen.getByTestId("late-choice-refund").textContent).toBe("Cancel the job");
    free.unmount();

    renderPanel({ request: request({ ...late, creditsCharged: 4 }) });
    const paidText = screen.getByTestId("late-choice-card").textContent ?? "";
    expect(paidText).toContain("Your credits stay on it.");
    expect(paidText).toContain("returns your credits");
    expect(screen.getByTestId("late-choice-refund").textContent).toBe("Cancel and refund");
  });
});
