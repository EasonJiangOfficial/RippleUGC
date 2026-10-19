// @vitest-environment jsdom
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
describe("CreditCalculator", () => {
  it("uses embedded admin layout without a second back link", () => {
    render(<CreditCalculator embedded />);
    expect(screen.queryByRole("link", { name: "Back to Admin" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Plan economics" })).toBeInTheDocument();
  });
  it("shows canonical plan economics for four destinations", () => {
    render(<CreditCalculator embedded />);
    const pro = screen.getByRole("region", { name: "PRO plan economics" });
    expect(within(pro).getByText("$149.00", { exact: false })).toBeInTheDocument();
    expect(within(pro).getByText("45 videos / month")).toBeInTheDocument();
    expect(within(pro).getByText("15 videos / month")).toBeInTheDocument();
    expect(within(pro).getByText("$61.00–$103.75")).toBeInTheDocument();
    expect(screen.getByText(/\$0\.20 per phone-posted destination/)).toBeInTheDocument();
    expect(screen.getAllByText(/before payment fees, infrastructure, support/).length).toBeGreaterThan(0);
  });
  it("states Lite's manual warm-up and non-phone posting path", () => {
    render(<CreditCalculator embedded />);
    const lite = screen.getByRole("region", { name: "LITE plan economics" });
    expect(within(lite).getByText(/0 phone-posted videos/)).toBeInTheDocument();
    expect(within(lite).getByText(/10 min\/platform\/day × 4 platforms/)).toBeInTheDocument();
    expect(within(lite).getByText(/Normal non-phone posting remains available/)).toBeInTheDocument();
    expect(within(lite).getByText("Not credit-metered")).toBeInTheDocument();
  });
  it("recomputes plan capacity when a destination is deselected", () => {
    render(<CreditCalculator embedded />);
    fireEvent.click(screen.getByLabelText("Facebook"));
    const pro = screen.getByRole("region", { name: "PRO plan economics" });
    expect(within(pro).getByText("60 videos / month")).toBeInTheDocument();
    expect(within(pro).getByText("16 videos / month")).toBeInTheDocument();
  });
  it("does not quote phone-posting capacity for Facebook without Instagram", () => {
    render(<CreditCalculator embedded />);
    fireEvent.click(screen.getByLabelText("Instagram"));
    expect(screen.getByRole("alert")).toHaveTextContent("requires Instagram");
    expect(screen.queryByTestId("plan-economics")).not.toBeInTheDocument();
    expect(screen.getByText(/Choose a valid Boosted destination set/)).toBeInTheDocument();
  });
  it("discloses full use of bundled account sets in direct-cost ranges", () => {
    render(<CreditCalculator embedded />);
    expect(screen.getByText(/all included Boosted account sets are active all month/)).toBeInTheDocument();
  });
  it("returns to the admin panel", () => {
    render(<CreditCalculator />);
    expect(screen.getByRole("link", { name: "Back to Admin" })).toHaveAttribute("href", "/admin");
  });
  it("opens with 30 days and four charged destinations", () => {
    render(<CreditCalculator />);
    expect(screen.getByLabelText("Days per month")).toHaveValue(30);
    expect(screen.getByTestId("calculator-total")).toHaveTextContent("60 credits / month");
    expect(screen.getByText("30 videos · 120 platform posts")).toBeInTheDocument();
  });
  it("changes volume and editing without any network request or purchase", () => {
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
    render(<CreditCalculator />);
    fireEvent.change(screen.getByLabelText("Videos per day"), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText("Videos needing editing this month"), { target: { value: "10" } });
    expect(screen.getByTestId("calculator-total")).toHaveTextContent("160 credits / month");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("refuses Facebook without Instagram in Boosted, but allows it in normal mode", () => {
    render(<CreditCalculator />);
    fireEvent.click(screen.getByLabelText("Instagram"));
    expect(screen.getByRole("alert")).toHaveTextContent("requires Instagram");
    expect(screen.queryByTestId("calculator-total")).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Normal (API)"));
    expect(screen.getByTestId("calculator-total")).toHaveTextContent("0 credits / month");
    expect(screen.getByLabelText("Facebook")).toBeChecked();
  });
  it("does not keep a stale total for blanks or editing above the volume", () => {
    render(<CreditCalculator />);
    fireEvent.change(screen.getByLabelText("Days per month"), { target: { value: "" } });
    expect(screen.queryByTestId("calculator-total")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Days per month")).toHaveAttribute("aria-invalid", "true");
    fireEvent.change(screen.getByLabelText("Days per month"), { target: { value: "30" } });
    fireEvent.change(screen.getByLabelText("Videos needing editing this month"), { target: { value: "31" } });
    expect(screen.queryByTestId("calculator-total")).not.toBeInTheDocument();
  });
  it("keeps extra deals separate and included deals out of the charge", () => {
    render(<CreditCalculator />);
    fireEvent.change(screen.getByLabelText("Extra Boosted deals per month"), { target: { value: "2" } });
    expect(screen.getByTestId("calculator-total")).toHaveTextContent("120 credits / month");
    expect(screen.getByText(/Included deals are not charged here/)).toBeInTheDocument();
  });
  it("offers Snapchat unticked; ticking it adds 0.5 per video in Boosted", () => {
    render(<CreditCalculator />);
    const snap = screen.getByLabelText("Snapchat");
    expect(snap).not.toBeChecked();
    expect(screen.getByTestId("calculator-total")).toHaveTextContent("60 credits / month");
    fireEvent.click(snap);
    expect(screen.getByTestId("calculator-total")).toHaveTextContent("75 credits / month");
  });
  it("refuses no destinations and recovers after a selection", () => {
    render(<CreditCalculator />);
    for (const label of ["TikTok", "Instagram", "YouTube", "Facebook"]) fireEvent.click(screen.getByLabelText(label));
    expect(screen.getByRole("alert")).toHaveTextContent("Choose at least one");
    fireEvent.click(screen.getByLabelText("TikTok"));
    expect(screen.getByTestId("calculator-total")).toHaveTextContent("15 credits / month");
  });
  it("uses independent brand ranges and the same per-video price across them", () => {
    render(<CreditCalculator />);
    fireEvent.change(screen.getByLabelText("Videos per day"), { target: { value: "4" } });
    fireEvent.change(screen.getByLabelText("Videos needing editing this month"), { target: { value: "120" } });
    fireEvent.change(screen.getByLabelText("Creators"), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText("Videos needing editing (%)"), { target: { value: "50" } });
    expect(screen.getByTestId("calculator-total")).toHaveTextContent("720 credits / month");
    const minimum = screen.getByRole("region", { name: "Minimum monthly scenario" });
    const selected = screen.getByRole("region", { name: "Selected monthly scenario" });
    const maximum = screen.getByRole("region", { name: "Maximum monthly scenario" });
    expect(within(minimum).getByText("$406.00")).toBeInTheDocument();
    expect(within(selected).getByText("$712.00")).toBeInTheDocument();
    expect(within(maximum).getByText("$1,324.00")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Selected videos per creator per day"), { target: { value: "5" } });
    expect(screen.queryByTestId("brand-estimate")).not.toBeInTheDocument();
    expect(screen.getByText(/Selected volume must fall between/)).toBeInTheDocument();
    expect(screen.getByTestId("calculator-total")).toHaveTextContent("720 credits / month");
  });
  it("keeps suggested rates advisory and invalid currency out of quotes", () => {
    render(<CreditCalculator />);
    fireEvent.click(screen.getByText("Cost assumptions and suggested rates"));
    fireEvent.change(screen.getByLabelText("Target contribution margin (%)"), { target: { value: "75" } });
    expect(screen.getByLabelText("Posting price per video (USD)")).toHaveValue(1.6);
    expect(screen.getByText(/Suggestions do not change your selling rates/)).toHaveTextContent("$3.20 per video");
    fireEvent.change(screen.getByLabelText("Posting price per video (USD)"), { target: { value: "" } });
    expect(screen.queryByTestId("brand-estimate")).not.toBeInTheDocument();
  });
  it("does not show assumed Swello direct costs in normal mode", () => {
    render(<CreditCalculator />);
    fireEvent.click(screen.getByLabelText("Normal (API)"));
    expect(screen.queryByTestId("brand-estimate")).not.toBeInTheDocument();
    expect(screen.getByText(/Normal posting costs are unknown here/)).toBeInTheDocument();
  });
});
