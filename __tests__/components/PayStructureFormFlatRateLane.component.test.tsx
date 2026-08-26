// @vitest-environment jsdom
/**
 * PayStructureForm — the ONE-TIME FLAT RATE lane (owner 2026-07-26: "there
 * should be an option for flat rate as well, like just a one-time flat rate
 * payment").
 *
 * The lane is deliberately the retainer's shape with a different CADENCE, so
 * these tests mirror PayStructureFormRetainerLane.component.test.tsx — including
 * the armed-but-blank guard, which exists for exactly the same reason
 * `checkRetainerArmed` does: submitting (enabled: true, amount: null) writes a
 * row the pay engine reads as the lane being OFF (`activeFlatRateAmount` in
 * lib/pay-cycle-service.ts returns null for a non-positive amount) while every
 * UI reads it as ON.
 *
 * The distinguishing property — pays ONCE, never again — is a SERVER
 * guarantee (CampaignFlatRateClaim's UNIQUE(campaignId, creatorId)), pinned in
 * lib/__tests__/pay-cycle-flat-rate.test.ts. What this file pins on the client
 * is that the lane is (a) independently toggleable, (b) validated, (c) cleared
 * whole when turned off, (d) freezable by the join wizard, and (e) DESCRIBED as
 * one-time so a brand cannot mistake it for the retainer sitting directly above
 * it in the same form.
 */
import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

import {
  PayStructureForm,
  type PayStructureFormProps,
  type PayStructureValues,
} from "@/components/campaigns/PayStructureForm";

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
  const view = render(
    <PayStructureForm
      initial={{ ...BASE, ...over }}
      saving={false}
      onSubmit={onSubmit}
      onCancel={vi.fn()}
      readOnly={props.readOnly}
      lockedLanes={props.lockedLanes}
    />,
  );
  return { ...view, onSubmit };
}

const flatRateToggle = () => screen.getByRole("button", { name: "Flat rate" });
const retainerToggle = () => screen.getByRole("button", { name: "Retainer" });
const saveButton = () => screen.getByRole("button", { name: /^Save$/ });
const amountInput = () =>
  screen.getByLabelText("Flat rate amount") as HTMLInputElement;

function submitBody(onSubmit: ReturnType<typeof vi.fn>): Record<string, unknown> {
  fireEvent.click(saveButton());
  expect(onSubmit).toHaveBeenCalledTimes(1);
  return onSubmit.mock.calls[0][0] as Record<string, unknown>;
}

describe("PayStructureForm — one-time flat rate lane", () => {
  it("seeds OFF (amount input hidden) when the campaign has no flat rate", () => {
    renderForm();
    expect(flatRateToggle().getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByLabelText("Flat rate amount")).toBeNull();
  });

  it("seeds ON with the amount prefilled when the campaign has one", () => {
    renderForm({ flatRateEnabled: true, flatRateAmount: 500 });
    expect(flatRateToggle().getAttribute("aria-pressed")).toBe("true");
    expect(amountInput().value).toBe("500");
  });

  it("says ONCE in words — the only thing separating it from the retainer", () => {
    renderForm({ flatRateEnabled: true, flatRateAmount: 500 });
    // Both the field label ("Amount (once)") and the helper copy say it.
    expect(screen.getAllByText(/once/i).length).toBeGreaterThanOrEqual(2);
    expect(
      screen.getByText(/not per cycle, not per video/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/then never again/i)).toBeInTheDocument();
  });

  it("the retainer's copy still says EVERY cycle — the two are not confusable", () => {
    renderForm({
      retainerEnabled: true,
      retainerAmount: 100,
      flatRateEnabled: true,
      flatRateAmount: 500,
    });
    expect(
      screen.getByText(/paid every pay cycle .* regardless of views/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/not per cycle, not per video/i)).toBeInTheDocument();
  });

  it("turning the lane ON and typing an amount submits both fields", () => {
    const onSubmit = vi.fn();
    renderForm({}, { onSubmit });
    fireEvent.click(flatRateToggle());
    fireEvent.change(amountInput(), { target: { value: "750" } });
    const body = submitBody(onSubmit);
    expect(body.flatRateEnabled).toBe(true);
    expect(body.flatRateAmount).toBe(750);
  });

  it("turning the lane OFF clears the WHOLE lane: enabled false AND amount null", () => {
    const onSubmit = vi.fn();
    renderForm({ flatRateEnabled: true, flatRateAmount: 500 }, { onSubmit });
    fireEvent.click(flatRateToggle());
    const body = submitBody(onSubmit);
    expect(body.flatRateEnabled).toBe(false);
    expect(body.flatRateAmount).toBeNull();
  });

  // ─── The armed-but-blank guard (checkFlatRateArmed) ──────────────────────

  it("blocks the save while the lane is ARMED with no amount, instead of writing a dead row", () => {
    const onSubmit = vi.fn();
    renderForm({ flatRateEnabled: true, flatRateAmount: null }, { onSubmit });
    expect(amountInput().value).toBe("");
    expect(screen.getByRole("alert")).toHaveTextContent(
      /Flat rate amount must be more than \$0 while the flat rate lane is on/i,
    );
    fireEvent.click(saveButton());
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it.each([["0"], ["0.00"], ["   "]])(
    "treats %s as an armed-but-empty flat rate too",
    (value) => {
      const onSubmit = vi.fn();
      renderForm({ flatRateEnabled: true, flatRateAmount: 500 }, { onSubmit });
      fireEvent.change(amountInput(), { target: { value } });
      expect(screen.getByRole("alert")).toHaveTextContent(
        /Flat rate amount must be more than \$0 while the flat rate lane is on/i,
      );
      fireEvent.click(saveButton());
      expect(onSubmit).not.toHaveBeenCalled();
    },
  );

  it("typing a positive amount clears the armed-but-empty block", () => {
    const onSubmit = vi.fn();
    renderForm({ flatRateEnabled: true, flatRateAmount: null }, { onSubmit });
    fireEvent.change(amountInput(), { target: { value: "500" } });
    expect(screen.queryByRole("alert")).toBeNull();
    const body = submitBody(onSubmit);
    expect(body.flatRateEnabled).toBe(true);
    expect(body.flatRateAmount).toBe(500);
  });

  it("blocks the save on a negative flat rate amount and says why", () => {
    const onSubmit = vi.fn();
    renderForm({ flatRateEnabled: true, flatRateAmount: 500 }, { onSubmit });
    fireEvent.change(amountInput(), { target: { value: "-5" } });
    expect(screen.getByRole("alert")).toHaveTextContent(
      /Flat rate amount must be a non-negative number/i,
    );
    fireEvent.click(saveButton());
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("a bad amount in a lane that is OFF never blocks the save", () => {
    const onSubmit = vi.fn();
    renderForm({ flatRateEnabled: true, flatRateAmount: 500 }, { onSubmit });
    fireEvent.change(amountInput(), { target: { value: "-5" } });
    fireEvent.click(flatRateToggle()); // OFF — the invalid draft is now inert
    expect(screen.queryByRole("alert")).toBeNull();
    const body = submitBody(onSubmit);
    expect(body.flatRateEnabled).toBe(false);
    expect(body.flatRateAmount).toBeNull();
  });

  // ─── Independence from the retainer ──────────────────────────────────────

  it("is INDEPENDENT of the retainer — both can be on at once, both submit", () => {
    const onSubmit = vi.fn();
    renderForm({}, { onSubmit });
    fireEvent.click(retainerToggle());
    fireEvent.change(screen.getByLabelText("Retainer amount"), {
      target: { value: "100" },
    });
    fireEvent.click(flatRateToggle());
    fireEvent.change(amountInput(), { target: { value: "500" } });
    const body = submitBody(onSubmit);
    expect(body.retainerEnabled).toBe(true);
    expect(body.retainerAmount).toBe(100);
    expect(body.flatRateEnabled).toBe(true);
    expect(body.flatRateAmount).toBe(500);
  });

  it("toggling the retainer OFF leaves the flat rate untouched", () => {
    const onSubmit = vi.fn();
    renderForm(
      {
        retainerEnabled: true,
        retainerAmount: 100,
        flatRateEnabled: true,
        flatRateAmount: 500,
      },
      { onSubmit },
    );
    fireEvent.click(retainerToggle());
    const body = submitBody(onSubmit);
    expect(body.retainerEnabled).toBe(false);
    expect(body.retainerAmount).toBeNull();
    expect(body.flatRateEnabled).toBe(true);
    expect(body.flatRateAmount).toBe(500);
  });

  // ─── readOnly + lockedLanes ──────────────────────────────────────────────

  it("readOnly states the lane as text, with no control and no Save row", () => {
    // Read-only is a summary, not a disabled form — so the lane is proved
    // uneditable by the ABSENCE of its controls, and proved un-hidden by the
    // amount and its once-only contract still being on screen.
    const onSubmit = vi.fn();
    const { container } = renderForm(
      { flatRateEnabled: true, flatRateAmount: 500 },
      { readOnly: true, onSubmit },
    );
    expect(container.querySelectorAll("input")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Flat rate" })).toBeNull();
    expect(screen.getByText("$500.00")).toBeInTheDocument();
    expect(screen.getByText(/once, on the first pay cycle/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Save$/ })).toBeNull();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("lockedLanes=['flatRate'] freezes the lane and OMITS its keys from the body", () => {
    // The join wizard's BRAND-SPONSORED case. finishSchema / JoinEdits now DO
    // declare the flat-rate keys (an OPEN campaign's joiner sets their own —
    // owner report 2026-08), but a sponsored master still freezes this lane and
    // finish-join strips every edit on it: this is the one where a joiner
    // editing the amount would be resizing a payment that can only ever be
    // made once, and a brand committed to that number.
    const onSubmit = vi.fn();
    renderForm(
      { flatRateEnabled: true, flatRateAmount: 500 },
      { lockedLanes: ["flatRate"], onSubmit },
    );
    expect(flatRateToggle()).toBeDisabled();
    expect(amountInput()).toBeDisabled();
    expect(amountInput().value).toBe("500");
    const body = submitBody(onSubmit);
    expect("flatRateEnabled" in body).toBe(false);
    expect("flatRateAmount" in body).toBe(false);
  });

  it("a locked flat-rate lane cannot block the joiner's save even when its amount is unusable", () => {
    // Parity with the retainer: a LOCKED lane's brand-owned values must never
    // wedge a save the joiner is entitled to make.
    const onSubmit = vi.fn();
    renderForm(
      { flatRateEnabled: true, flatRateAmount: null },
      { lockedLanes: ["flatRate"], onSubmit },
    );
    expect(screen.queryByRole("alert")).toBeNull();
    const body = submitBody(onSubmit);
    expect("flatRateEnabled" in body).toBe(false);
  });

  it("locking the flat rate leaves the retainer editable (lanes freeze independently)", () => {
    const onSubmit = vi.fn();
    renderForm(
      {
        retainerEnabled: true,
        retainerAmount: 100,
        flatRateEnabled: true,
        flatRateAmount: 500,
      },
      { lockedLanes: ["flatRate"], onSubmit },
    );
    expect(retainerToggle()).not.toBeDisabled();
    fireEvent.change(screen.getByLabelText("Retainer amount"), {
      target: { value: "150" },
    });
    const body = submitBody(onSubmit);
    expect(body.retainerAmount).toBe(150);
    expect("flatRateAmount" in body).toBe(false);
  });
});
