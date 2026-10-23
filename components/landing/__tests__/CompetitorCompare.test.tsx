// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import CompetitorCompare from "@/components/landing/CompetitorCompare";

describe("CompetitorCompare", () => {
  it("shows a VA, Buffer, Repurpose, and Ripple, with no price row", () => {
    const { container } = render(<CompetitorCompare />);
    const table = container.querySelector("[data-competitor-compare]");
    expect(table).toBeTruthy();
    const text = table?.textContent ?? "";
    expect(text).toContain("Buffer");
    expect(text).toContain("Repurpose");
    expect(text).toContain("Ripple");
    expect(text).toContain("VA");
    // Owner, 2026-10-03: "get rid of price". No dollar figure, no month row.
    expect(text).not.toMatch(/\$\d/);
    expect(container.querySelector('[data-compare-row="month"]')).toBeNull();
    // ⬅️ 2026-10-21: the warm-up and VPN rows went with boosted (phone)
    // posting. Ripple now posts like the schedulers, so it claims neither.
    expect(container.querySelector('[data-compare-row="vpn"]')).toBeNull();
    expect(container.querySelector('[data-compare-row="warmup"]')).toBeNull();
    expect(text).not.toMatch(/VPN|warm|shadowban|phone/i);
    const rows = [...container.querySelectorAll("[data-compare-row]")].map((r) =>
      r.getAttribute("data-compare-row"),
    );
    expect(rows).toEqual(["edit", "ideas", "deals"]);
  });

  it("ticks only the Ripple column", () => {
    const { container } = render(<CompetitorCompare />);
    const checks = container.querySelectorAll(
      "[data-competitor-compare] [role='cell'] svg",
    );
    expect(checks.length).toBe(3);
    expect(container.querySelector('[data-compare-row="post"]')).toBeNull();
    for (const row of container.querySelectorAll("[data-compare-row]")) {
      const cells = row.querySelectorAll("[role='cell']");
      expect(cells.length).toBe(4);
      // Only the last cell (Ripple) carries the check.
      cells.forEach((c, i) => expect(!!c.querySelector("svg")).toBe(i === cells.length - 1));
    }
  });
});
