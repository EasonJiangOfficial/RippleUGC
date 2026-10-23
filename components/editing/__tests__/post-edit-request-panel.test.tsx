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
};
const BROKE: EditRequestGateDto = { ...FUNDED, balanceCredits: 1 };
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

it("quotes the total for the explicit finished-video count before sending", () => {
  const { container } = renderPanel({ videoCount: 3, onVideoCountChange: vi.fn(), initialComposerOpen: true });
  expect(screen.getByLabelText("Finished videos requested")).toBeTruthy();
  expect(screen.getByTestId("post-edit-request-submit").textContent).toContain("12 credits");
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

  it("⚠️ Q8, INVERTED 2026-08-15: an ineligible plan now sees the PRICE named, on purpose", () => {
    // ═══ WHY THIS FLIPPED ═════════════════════════════════════════════════
    // This test used to assert the opposite: LITE is not short of credits, it
    // is not metered on them at all, so naming a figure would be a lie about a
    // product it does not have — so the panel said only "Editor requests are
    // on Pro and Max" and nothing numeric.
    //
    // Owner, 2026-08-15: "make sure lite auto-editing in any of the flows is
    // greyed out and shows that they need to upgrade and allows them to skip
    // it." The panel's refusal copy (components/editing/PostEditRequestPanel.tsx)
    // changed to state the PRICE of an edit and that the plan carries no
    // credits to pay it with — "Having an editor cut this costs 4 credits,
    // and your plan doesn't include credits. Planning and posting this video
    // yourself carries on as normal." That is a credit figure, deliberately:
    // a creator told only "Pro and Max" learns a tier name; one told "4
    // credits, and your plan has none" learns what they would be buying. The
    // old "no credit anywhere" contract would now catch the FIX as a bug.
    const { container } = renderPanel({ gate: LITE });

    expect(container.textContent).toMatch(/4 credits/);
    expect(container.textContent).toMatch(/your plan doesn't include credits/i);
    // What is still true, and still worth pinning: no upsell inviting a
    // top-up, because LITE cannot buy a partial credit balance — the only way
    // out is a plan change, which the "See plans" link (asserted elsewhere)
    // already offers.
    expect(container.textContent).not.toMatch(/top-up/i);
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

  it("Q6 — short on credits ⇒ the block AND the way out are on screen before any work", () => {
    renderPanel({ gate: BROKE, initialComposerOpen: true, onBuyCredits: vi.fn() });

    expect(screen.getByText(/You need 3 more credits/i)).toBeTruthy();
    expect(screen.getByTestId("post-edit-request-buy-credits")).toBeTruthy();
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

  it("names the price ON THE BUTTON, so nobody is charged 4 credits by surprise", () => {
    // ⬅️ MOVED 2026-08-08. Owner: *"the button at the bottom should tell me how
    // much credits it costs"*. It used to be a separate "Uses 4 credits" caption
    // beside the control; it is now part of the control's own label, and what
    // sits beside it is the BALANCE, which a bare price cannot convey.
    const { container } = renderPanel({ assets: [ASSET], initialComposerOpen: true });
    const button = screen.getByTestId("post-edit-request-submit");
    expect(button.textContent).toMatch(/Send to editors/);
    expect(button.textContent).toMatch(/4 credits/);
    expect(container.textContent).toMatch(/left/);
  });

  it("takes the price from the GATE, never from a literal", () => {
    // ⚠️ MUTATION SENTINEL. `gate.requiredCredits` is `priceCredits("EDIT", 1)`
    // resolved server-side from the same versioned rate table the debit uses. A
    // hard-coded "4 credits" would have been wrong within the hour of the rate
    // table being re-versioned — which is exactly what happened on 2026-08-08.
    renderPanel({
      assets: [ASSET],
      initialComposerOpen: true,
      gate: { ...FUNDED, requiredCredits: 9 },
    });
    expect(screen.getByTestId("post-edit-request-submit").textContent).toMatch(
      /9 credits/,
    );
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
