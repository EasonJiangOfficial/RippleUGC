// @vitest-environment jsdom
/**
 * PayStructureForm — the two lanes added by the pay-structure unification:
 *
 *   1. RETAINER — an independently toggleable fixed per-pay-cycle amount that
 *      pays regardless of views. Seeds from (retainerEnabled, retainerAmount),
 *      clears to (false, null) when toggled OFF — mirroring the CPM lane's
 *      whole-lane clear, so "retainer off" can never leave a live amount
 *      behind server-side.
 *   2. VIEW COUNTING — viewAggregationMode HIGHEST|COMBINED plus viewFreezeDays.
 *      The freeze field PREFILLS DEFAULT_VIEW_FREEZE_DAYS (14) as a real,
 *      editable value (owner 2026-07-26), and a CLEARED field still submits
 *      null === "inherit the admin site setting". These are NOT a toggle-off
 *      lane: both ride in EVERY submitted body.
 *
 * Both lanes are money-affecting (they change what a creator is paid and which
 * views count), so the bounds are pinned here as well as server-side: the
 * client checks mirror the zod schema on PATCH /api/campaigns/[id], which
 * remains the authority.
 *
 * `readOnly` must keep working for the new lanes — a brand-controlled replica
 * shows them without letting the viewer change them (the disabled <fieldset>
 * is the affordance; the server strip is the backstop).
 */
import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

import {
  PayStructureForm,
  type PayStructureFormProps,
  type PayStructureValues,
} from "@/components/campaigns/PayStructureForm";
import { DEFAULT_VIEW_FREEZE_DAYS } from "@/lib/view-freeze-defaults";

/** Base pay only — both bonus lanes quiet, both new lanes at their defaults. */
const BASE: PayStructureValues = {
  paymentPerVideo: 10,
  basePayMinViews: 0,
  viewBonuses: [],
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
};

function renderForm(
  over: Partial<PayStructureValues> = {},
  props: {
    readOnly?: boolean;
    onSubmit?: (b: Record<string, unknown>) => void;
    lockedLanes?: PayStructureFormProps["lockedLanes"];
  } = {},
) {
  const onSubmit = props.onSubmit ?? vi.fn();
  render(
    <PayStructureForm
      initial={{ ...BASE, ...over }}
      saving={false}
      onSubmit={onSubmit}
      onCancel={vi.fn()}
      readOnly={props.readOnly}
      lockedLanes={props.lockedLanes}
    />,
  );
  return { onSubmit };
}

const retainerToggle = () => screen.getByRole("button", { name: "Retainer" });
const saveButton = () => screen.getByRole("button", { name: /^Save$/ });
const freezeInput = () =>
  screen.getByLabelText("View freeze days") as HTMLInputElement;
const amountInput = () =>
  screen.getByLabelText("Retainer amount") as HTMLInputElement;

function submitBody(onSubmit: ReturnType<typeof vi.fn>): Record<string, unknown> {
  fireEvent.click(saveButton());
  expect(onSubmit).toHaveBeenCalledTimes(1);
  return onSubmit.mock.calls[0][0] as Record<string, unknown>;
}

// ─── Retainer lane ─────────────────────────────────────────────────────────

describe("PayStructureForm — retainer lane", () => {
  it("seeds OFF (amount input hidden) when the campaign has no retainer", () => {
    renderForm();
    expect(retainerToggle().getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByLabelText("Retainer amount")).toBeNull();
  });

  it("seeds ON with the amount prefilled when the campaign has one", () => {
    renderForm({ retainerEnabled: true, retainerAmount: 250 });
    expect(retainerToggle().getAttribute("aria-pressed")).toBe("true");
    expect(amountInput().value).toBe("250");
  });

  it("explains that it pays regardless of views (owner: flat rate / retainer pay)", () => {
    renderForm({ retainerEnabled: true, retainerAmount: 250 });
    expect(
      screen.getByText(/paid every pay cycle .* regardless of views/i),
    ).toBeInTheDocument();
  });

  it("turning the lane ON and typing an amount submits both fields", () => {
    const onSubmit = vi.fn();
    renderForm({}, { onSubmit });
    fireEvent.click(retainerToggle());
    fireEvent.change(amountInput(), { target: { value: "500" } });
    const body = submitBody(onSubmit);
    expect(body.retainerEnabled).toBe(true);
    expect(body.retainerAmount).toBe(500);
  });

  it("turning the lane OFF clears the WHOLE lane: enabled false AND amount null", () => {
    // The lie this pins against: submitting only `retainerEnabled: false` and
    // leaving a live `retainerAmount` behind — "off" that still carries money.
    const onSubmit = vi.fn();
    renderForm({ retainerEnabled: true, retainerAmount: 250 }, { onSubmit });
    fireEvent.click(retainerToggle()); // ON → OFF
    const body = submitBody(onSubmit);
    expect(body.retainerEnabled).toBe(false);
    expect(body.retainerAmount).toBeNull();
  });

  it("blocks the save while the lane is ARMED with no amount, instead of writing a dead row", () => {
    // CHANGED (was: "submits a null amount"). Submitting (enabled: true,
    // amount: null) writes a row the pay engine reads as the lane being OFF —
    // activeRetainerAmount (lib/pay-cycle-service.ts) returns null for a
    // non-positive amount — while every UI reads it as ON. The editor is the
    // only place that contradiction can be caught, so it refuses the save and
    // names the two ways out (fill it in, or turn the lane off).
    const onSubmit = vi.fn();
    renderForm({ retainerEnabled: true, retainerAmount: null }, { onSubmit });
    expect(amountInput().value).toBe("");
    expect(screen.getByRole("alert")).toHaveTextContent(
      /Retainer amount must be more than \$0 while the retainer lane is on/i,
    );
    fireEvent.click(saveButton());
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it.each([["0"], ["0.00"], ["   "]])(
    "treats %s as an armed-but-empty retainer too",
    (value) => {
      const onSubmit = vi.fn();
      renderForm({ retainerEnabled: true, retainerAmount: 250 }, { onSubmit });
      fireEvent.change(amountInput(), { target: { value } });
      expect(screen.getByRole("alert")).toHaveTextContent(
        /Retainer amount must be more than \$0 while the retainer lane is on/i,
      );
      fireEvent.click(saveButton());
      expect(onSubmit).not.toHaveBeenCalled();
    },
  );

  it("typing a positive amount clears the armed-but-empty block", () => {
    const onSubmit = vi.fn();
    renderForm({ retainerEnabled: true, retainerAmount: null }, { onSubmit });
    fireEvent.change(amountInput(), { target: { value: "250" } });
    expect(screen.queryByRole("alert")).toBeNull();
    const body = submitBody(onSubmit);
    expect(body.retainerEnabled).toBe(true);
    expect(body.retainerAmount).toBe(250);
  });

  it("blocks the save on a negative retainer amount and says why", () => {
    const onSubmit = vi.fn();
    renderForm({ retainerEnabled: true, retainerAmount: 250 }, { onSubmit });
    fireEvent.change(amountInput(), { target: { value: "-5" } });
    expect(screen.getByRole("alert")).toHaveTextContent(
      /Retainer amount must be a non-negative number/i,
    );
    fireEvent.click(saveButton());
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("a bad amount in a lane that is OFF never blocks the save", () => {
    // Only ACTIVE lanes are validated — the OFF lane is cleared on submit, so
    // stale garbage in it must not be able to wedge an unrelated pay edit.
    const onSubmit = vi.fn();
    renderForm({ retainerEnabled: true, retainerAmount: 250 }, { onSubmit });
    fireEvent.change(amountInput(), { target: { value: "-5" } });
    fireEvent.click(retainerToggle()); // OFF — the invalid draft is now inert
    expect(screen.queryByRole("alert")).toBeNull();
    const body = submitBody(onSubmit);
    expect(body.retainerEnabled).toBe(false);
    expect(body.retainerAmount).toBeNull();
  });
});

// ─── View counting: aggregation mode + freeze window ───────────────────────

describe("PayStructureForm — view aggregation mode", () => {
  it("seeds HIGHEST (today's default) and submits it unchanged", () => {
    const onSubmit = vi.fn();
    renderForm({}, { onSubmit });
    expect(
      screen.getByRole("button", { name: "Highest platform" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByRole("button", { name: "Combine platforms" }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(submitBody(onSubmit).viewAggregationMode).toBe("HIGHEST");
  });

  it("seeds COMBINED when the campaign is configured that way", () => {
    renderForm({ viewAggregationMode: "COMBINED" });
    expect(
      screen.getByRole("button", { name: "Combine platforms" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("switching to COMBINED submits COMBINED", () => {
    const onSubmit = vi.fn();
    renderForm({}, { onSubmit });
    fireEvent.click(screen.getByRole("button", { name: "Combine platforms" }));
    expect(submitBody(onSubmit).viewAggregationMode).toBe("COMBINED");
  });

  it("switching back to HIGHEST submits HIGHEST (the toggle is not one-way)", () => {
    const onSubmit = vi.fn();
    renderForm({ viewAggregationMode: "COMBINED" }, { onSubmit });
    fireEvent.click(screen.getByRole("button", { name: "Highest platform" }));
    expect(submitBody(onSubmit).viewAggregationMode).toBe("HIGHEST");
  });
});

describe("PayStructureForm — view freeze window (14 prefilled, blank = inherit)", () => {
  // CHANGED (owner 2026-07-26: "for the view window it should have 14 in the
  // spot, like in the field, as default"). The field used to render EMPTY with
  // a "Default" placeholder; it now prefills the platform default as a real,
  // editable value. The inherit path is unchanged and still reachable — it is
  // now reached by CLEARING the field rather than by leaving it untouched,
  // which is what the two tests below pin.
  it("prefills 14 as a real value when the campaign inherits", () => {
    renderForm();
    expect(freezeInput().value).toBe(String(DEFAULT_VIEW_FREEZE_DAYS));
    expect(freezeInput().value).toBe("14");
  });

  it("keeps the 'Default' placeholder for the cleared state", () => {
    renderForm();
    fireEvent.change(freezeInput(), { target: { value: "" } });
    expect(freezeInput().value).toBe("");
    expect(freezeInput().getAttribute("placeholder")).toBe("Default");
  });

  it("submits the prefilled 14 as an explicit value when left untouched", () => {
    const onSubmit = vi.fn();
    renderForm({}, { onSubmit });
    expect(submitBody(onSubmit).viewFreezeDays).toBe(14);
  });

  it("submits null for a blank input — inherit the admin site setting", () => {
    const onSubmit = vi.fn();
    renderForm({}, { onSubmit });
    fireEvent.change(freezeInput(), { target: { value: "" } });
    expect(submitBody(onSubmit).viewFreezeDays).toBeNull();
  });

  it("an explicitly-saved 14 round-trips as 14, not as inherit", () => {
    // Saving 14 and inheriting 14 resolve to the same window TODAY (the site
    // default is also 14) but they are different rows, and the form must not
    // quietly convert one into the other in either direction.
    const onSubmit = vi.fn();
    renderForm({ viewFreezeDays: 14 }, { onSubmit });
    expect(freezeInput().value).toBe("14");
    expect(submitBody(onSubmit).viewFreezeDays).toBe(14);
  });

  it("seeds and submits an explicit per-campaign override", () => {
    const onSubmit = vi.fn();
    renderForm({ viewFreezeDays: 30 }, { onSubmit });
    expect(freezeInput().value).toBe("30");
    expect(submitBody(onSubmit).viewFreezeDays).toBe(30);
  });

  it("clearing an explicit override back to blank submits null (re-inherit)", () => {
    const onSubmit = vi.fn();
    renderForm({ viewFreezeDays: 30 }, { onSubmit });
    fireEvent.change(freezeInput(), { target: { value: "" } });
    expect(submitBody(onSubmit).viewFreezeDays).toBeNull();
  });

  it.each([
    ["0", "below the 1-day floor"],
    ["366", "above the 365-day admin bound"],
    ["14.5", "non-integer"],
  ])("blocks the save on viewFreezeDays %s (%s)", (value) => {
    const onSubmit = vi.fn();
    renderForm({}, { onSubmit });
    fireEvent.change(freezeInput(), { target: { value } });
    expect(screen.getByRole("alert")).toHaveTextContent(
      /View freeze must be a whole number of days between 1 and 365/i,
    );
    fireEvent.click(saveButton());
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it.each([["1"], ["365"]])("accepts the boundary value %s", (value) => {
    const onSubmit = vi.fn();
    renderForm({}, { onSubmit });
    fireEvent.change(freezeInput(), { target: { value } });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(submitBody(onSubmit).viewFreezeDays).toBe(Number(value));
  });
});

// ─── readOnly across the new lanes ─────────────────────────────────────────

describe("PayStructureForm — readOnly covers the new lanes", () => {
  it("disables the retainer, aggregation and freeze controls (brand-controlled pay)", () => {
    renderForm(
      {
        retainerEnabled: true,
        retainerAmount: 250,
        viewAggregationMode: "COMBINED",
        viewFreezeDays: 30,
      },
      { readOnly: true },
    );
    // A disabled <fieldset> natively disables every nested control.
    expect(retainerToggle()).toBeDisabled();
    expect(amountInput()).toBeDisabled();
    expect(freezeInput()).toBeDisabled();
    expect(screen.getByRole("button", { name: "Combine platforms" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Highest platform" })).toBeDisabled();
  });

  it("still SHOWS the configured values (display-only, not hidden)", () => {
    renderForm(
      {
        retainerEnabled: true,
        retainerAmount: 250,
        viewAggregationMode: "COMBINED",
        viewFreezeDays: 30,
      },
      { readOnly: true },
    );
    expect(amountInput().value).toBe("250");
    expect(freezeInput().value).toBe("30");
    expect(
      screen.getByRole("button", { name: "Combine platforms" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("renders no default Save row, so a read-only viewer cannot submit at all", () => {
    const onSubmit = vi.fn();
    renderForm({ retainerEnabled: true, retainerAmount: 250 }, { readOnly: true, onSubmit });
    expect(screen.queryByRole("button", { name: /^Save$/ })).toBeNull();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

// ─── Per-lane locking for the join flow (finding M3) ───────────────────────

describe("PayStructureForm — lockedLanes freezes ONE lane, not the form", () => {
  // The join wizard passes these lanes ONLY for a BRAND-SPONSORED master, where
  // the brand committed to the numbers and finish-join copies them onto the
  // replica verbatim (its brand strip drops every edit except `notes`). The
  // prop used to be passed unconditionally because finishSchema / JoinEdits did
  // not declare the keys — a schema limitation shown to an OPEN campaign's
  // joiner as "Set by the campaign" with no brand anywhere (owner report
  // 2026-08). The commit accepts all six now, so a NOT-sponsored master passes
  // NOTHING here; see app/campaigns/join/__tests__/JoinCampaignWizard.flow.test.tsx.
  // This suite pins the FORM's contract, which is unchanged: a locked lane shows
  // its real value, frozen, and is never submitted.
  const LOCKED = ["counting", "retainer"] as const;
  const CONFIGURED: Partial<PayStructureValues> = {
    viewAggregationMode: "COMBINED",
    viewFreezeDays: 30,
    retainerEnabled: true,
    retainerAmount: 250,
  };

  it("disables the locked lanes' controls while the rest of the form stays editable", () => {
    renderForm(CONFIGURED, { lockedLanes: LOCKED });
    expect(retainerToggle()).toBeDisabled();
    expect(amountInput()).toBeDisabled();
    expect(freezeInput()).toBeDisabled();
    expect(screen.getByRole("button", { name: "Combine platforms" })).toBeDisabled();
    // NOT locked — the joiner really does own these.
    expect(screen.getByLabelText("Base pay per video")).not.toBeDisabled();
    expect(screen.getByRole("button", { name: "CPM" })).not.toBeDisabled();
  });

  it("still SHOWS the master's configured values (display-only, not hidden)", () => {
    renderForm(CONFIGURED, { lockedLanes: LOCKED });
    expect(amountInput().value).toBe("250");
    expect(freezeInput().value).toBe("30");
    expect(retainerToggle()).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Combine platforms" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("labels each locked lane 'Set by the campaign' rather than looking merely broken", () => {
    renderForm(CONFIGURED, { lockedLanes: LOCKED });
    expect(screen.getAllByText("Set by the campaign")).toHaveLength(2);
    // The whole-form read-only banner is a DIFFERENT state and must not appear.
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("OMITS the locked lanes from the submitted body (nothing silently dropped)", () => {
    const onSubmit = vi.fn();
    renderForm(CONFIGURED, { lockedLanes: LOCKED, onSubmit });
    const body = submitBody(onSubmit);
    for (const key of [
      "viewAggregationMode",
      "viewFreezeDays",
      "retainerEnabled",
      "retainerAmount",
    ]) {
      expect(key in body).toBe(false);
    }
    // The lanes the joiner DOES own still ride.
    expect(body.paymentPerVideo).toBe(10);
    expect(body.viewBonusMode).toBe("REPLACE");
  });

  it("locking one lane leaves the other one editable and submitted", () => {
    const onSubmit = vi.fn();
    renderForm(CONFIGURED, { lockedLanes: ["retainer"], onSubmit });
    expect(retainerToggle()).toBeDisabled();
    expect(freezeInput()).not.toBeDisabled();
    const body = submitBody(onSubmit);
    expect("retainerEnabled" in body).toBe(false);
    expect(body.viewAggregationMode).toBe("COMBINED");
    expect(body.viewFreezeDays).toBe(30);
  });

  it("a locked lane's stale invalid draft can never wedge the save", () => {
    // The counting lane is validated only when it is editable — a master with
    // an out-of-range freeze window must not make the join un-finishable.
    const onSubmit = vi.fn();
    renderForm({ viewFreezeDays: 400 }, { lockedLanes: LOCKED, onSubmit });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(submitBody(onSubmit)).toBeTruthy();
  });

  it("no lockedLanes prop = today's behavior: everything editable and submitted", () => {
    const onSubmit = vi.fn();
    renderForm(CONFIGURED, { onSubmit });
    expect(retainerToggle()).not.toBeDisabled();
    expect(screen.queryByText("Set by the campaign")).toBeNull();
    const body = submitBody(onSubmit);
    expect(body.viewAggregationMode).toBe("COMBINED");
    expect(body.retainerAmount).toBe(250);
  });
});

// ─── The mode control the unification restored ─────────────────────────────

describe("PayStructureForm — view bonus mode is editable", () => {
  it("seeds REPLACE (the schema/DB default) and submits the chosen mode", () => {
    // Money-affecting: ADD pays the bonus ON TOP of base pay. The brand
    // payments page and the creator campaign page each used to own this
    // control; the shared form now owns it for both.
    const onSubmit = vi.fn();
    renderForm({ viewBonuses: [{ views: 10_000, bonus: 50 }] }, { onSubmit });
    const replace = screen.getByRole("radio", {
      name: /replace base pay/i,
    }) as HTMLInputElement;
    const add = screen.getByRole("radio", {
      name: /add onto base pay/i,
    }) as HTMLInputElement;
    expect(replace.checked).toBe(true);
    expect(add.checked).toBe(false);

    fireEvent.click(add);
    expect(submitBody(onSubmit).viewBonusMode).toBe("ADD");
  });

  it("two concurrent editors do not share one radio group (useId-scoped name)", () => {
    // A hardcoded `name="viewBonusMode"` makes every PayStructureForm on the
    // page ONE native radio group, so picking ADD in the campaign you are
    // editing silently un-picks the other campaign's mode — and the browser
    // reports the un-picked one as unchecked on submit. Money-affecting.
    const onSubmitA = vi.fn();
    const onSubmitB = vi.fn();
    render(
      <>
        <PayStructureForm
          initial={{ ...BASE, viewBonuses: [{ views: 10_000, bonus: 50 }] }}
          saving={false}
          onSubmit={onSubmitA}
          onCancel={vi.fn()}
        />
        <PayStructureForm
          initial={{ ...BASE, viewBonuses: [{ views: 10_000, bonus: 50 }] }}
          saving={false}
          onSubmit={onSubmitB}
          onCancel={vi.fn()}
        />
      </>,
    );
    const adds = screen.getAllByRole("radio", {
      name: /add onto base pay/i,
    }) as HTMLInputElement[];
    const replaces = screen.getAllByRole("radio", {
      name: /replace base pay/i,
    }) as HTMLInputElement[];
    expect(adds).toHaveLength(2);
    expect(adds[0].name).not.toBe(adds[1].name);

    fireEvent.click(adds[0]);
    expect(adds[0].checked).toBe(true);
    // The SECOND form is untouched — this is what a shared `name` breaks.
    expect(adds[1].checked).toBe(false);
    expect(replaces[1].checked).toBe(true);
  });
});
