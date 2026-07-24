// @vitest-environment jsdom
/**
 * PayStructureForm — the two lanes added by the pay-structure unification:
 *
 *   1. RETAINER — an independently toggleable fixed per-pay-cycle amount that
 *      pays regardless of views. Seeds from (retainerEnabled, retainerAmount),
 *      clears to (false, null) when toggled OFF — mirroring the CPM lane's
 *      whole-lane clear, so "retainer off" can never leave a live amount
 *      behind server-side.
 *   2. VIEW COUNTING — viewAggregationMode HIGHEST|COMBINED plus viewFreezeDays
 *      with the brand page's inherit-default semantics (blank input === null
 *      === "inherit the admin site setting"). These are NOT a toggle-off lane:
 *      both ride in EVERY submitted body.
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
  type PayStructureValues,
} from "@/components/campaigns/PayStructureForm";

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
  viewAggregationMode: "HIGHEST",
  viewFreezeDays: null,
  retainerEnabled: false,
  retainerAmount: null,
};

function renderForm(
  over: Partial<PayStructureValues> = {},
  props: { readOnly?: boolean; onSubmit?: (b: Record<string, unknown>) => void } = {},
) {
  const onSubmit = props.onSubmit ?? vi.fn();
  render(
    <PayStructureForm
      initial={{ ...BASE, ...over }}
      saving={false}
      onSubmit={onSubmit}
      onCancel={vi.fn()}
      readOnly={props.readOnly}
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

  it("an enabled-but-blank retainer submits a null amount (lane inactive, not NaN)", () => {
    const onSubmit = vi.fn();
    renderForm({ retainerEnabled: true, retainerAmount: null }, { onSubmit });
    expect(amountInput().value).toBe("");
    const body = submitBody(onSubmit);
    expect(body.retainerEnabled).toBe(true);
    expect(body.retainerAmount).toBeNull();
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

describe("PayStructureForm — view freeze window (inherit-default)", () => {
  it("renders blank with a 'Default' placeholder when the campaign inherits", () => {
    renderForm();
    expect(freezeInput().value).toBe("");
    expect(freezeInput().getAttribute("placeholder")).toBe("Default");
  });

  it("submits null for a blank input — inherit the admin site setting", () => {
    const onSubmit = vi.fn();
    renderForm({}, { onSubmit });
    expect(submitBody(onSubmit).viewFreezeDays).toBeNull();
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
});
