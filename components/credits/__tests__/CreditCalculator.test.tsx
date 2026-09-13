// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { CreditCalculator } from "../CreditCalculator";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
describe("CreditCalculator", () => {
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
