// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import CompetitorCompare from "@/components/landing/CompetitorCompare";

describe("CompetitorCompare", () => {
  it("shows Buffer, Repurpose, and Ripple with the 30-day prices", () => {
    const { container } = render(<CompetitorCompare />);
    const table = container.querySelector("[data-competitor-compare]");
    expect(table).toBeTruthy();
    const text = table?.textContent ?? "";
    expect(text).toContain("Buffer");
    expect(text).toContain("Repurpose");
    expect(text).toContain("Ripple");
    expect(text).toContain("$24");
    expect(text).toContain("$35");
    expect(text).toContain("$149");
  });

  it("ticks only the Ripple column", () => {
    const { container } = render(<CompetitorCompare />);
    const checks = container.querySelectorAll(
      "[data-competitor-compare] [role='cell'] svg",
    );
    expect(checks.length).toBe(5);
    const month = container.querySelector('[data-compare-row="month"]');
    expect(month?.querySelector("svg")).toBeTruthy();
  });
});
