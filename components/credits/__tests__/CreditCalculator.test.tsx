// @vitest-environment jsdom
// Rewritten 2026-10-21: credits are editing-only (owner: "disable the credits
// system except for editing"), so the calculator lost its posting modes,
// platform picks, extra Boosted deals and the boosted brand quote.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render as renderUi, screen, within } from "@testing-library/react";
import { cloneElement, type ReactElement } from "react";
import { CreditCalculator } from "../CreditCalculator";
import { creditCalculatorEconomicsPayload } from "@/lib/admin/credit-plan-economics";

const economics = creditCalculatorEconomicsPayload();
function render(element: ReactElement) {
  return renderUi(cloneElement(
    element as ReactElement<{ initialEconomics?: typeof economics }>,
    { initialEconomics: economics },
  ));
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
describe("CreditCalculator (editing only)", () => {
  it("uses embedded admin layout without a second back link", () => {
    render(<CreditCalculator embedded />);
    expect(screen.queryByRole("link", { name: "Back to Admin" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Plan economics" })).toBeInTheDocument();
  });
  it("returns to the admin panel", () => {
    render(<CreditCalculator />);
    expect(screen.getByRole("link", { name: "Back to Admin" })).toHaveAttribute("href", "/admin");
  });
  it("shows each metered plan's credits as edits and editor pay", () => {
    render(<CreditCalculator embedded />);
    const pro = screen.getByRole("region", { name: "Pro plan economics" });
    expect(within(pro).getByText("56 (14 edits)")).toBeInTheDocument();
    expect(within(pro).getByText("$49.00")).toBeInTheDocument();
    const max = screen.getByRole("region", { name: "Max plan economics" });
    expect(within(max).getByText("80 (20 edits)")).toBeInTheDocument();
    expect(within(max).getByText("$70.00")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Lite plan economics" })).not.toBeInTheDocument();
  });
  it("prices edits without any network request or purchase", () => {
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
    render(<CreditCalculator />);
    expect(screen.getByTestId("calculator-total")).toHaveTextContent("0 credits / month");
    fireEvent.change(screen.getByLabelText("Videos needing an edit this month"), { target: { value: "10" } });
    expect(screen.getByTestId("calculator-total")).toHaveTextContent("40 credits / month");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("drops a stale total on an invalid input", () => {
    render(<CreditCalculator />);
    fireEvent.change(screen.getByLabelText("Videos needing an edit this month"), { target: { value: "" } });
    expect(screen.queryByTestId("calculator-total")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Videos needing an edit this month")).toHaveAttribute("aria-invalid", "true");
  });
  it("says nothing about boosted, premium, warm-up or a posting cost", () => {
    const { container } = render(<CreditCalculator embedded />);
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/boost|premium|warm-up|warmup|per platform|Snapchat/i);
    expect(text).toMatch(/Posting is free/);
  });
});
