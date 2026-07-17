// @vitest-environment jsdom
/**
 * R3-W3 redesign wave: PayoutStatementsSection is a PRESENTATIONAL SHELL for
 * plan §6's "new earnings/statements" scope addition (see the component's
 * own doc comment) — no real data wiring exists yet, so this test only
 * verifies the shell renders shadcn primitives correctly and NEVER
 * fabricates numbers when unfed. A future wave that wires real data should
 * extend this suite with a populated-rows case using the real payload shape.
 */
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  PayoutStatementsSection,
  type PayoutStatement,
} from "@/components/finances/PayoutStatementsSection";

const SAMPLE: PayoutStatement[] = [
  {
    id: "stmt-1",
    periodLabel: "June 2026",
    periodStart: "2026-06-01T00:00:00.000Z",
    periodEnd: "2026-06-30T23:59:59.000Z",
    totalAmount: 482.5,
    downloadUrl: "/api/finances/statements/stmt-1",
  },
  {
    id: "stmt-2",
    periodLabel: "May 2026",
    periodStart: "2026-05-01T00:00:00.000Z",
    periodEnd: "2026-05-31T23:59:59.000Z",
    totalAmount: 0,
    downloadUrl: null,
  },
];

describe("PayoutStatementsSection — presentational shell (R3-W3)", () => {
  it("renders the shadcn Card surface (not GlassCard)", () => {
    const { container } = render(<PayoutStatementsSection statements={SAMPLE} />);
    const cardRoot = container.querySelector(".bg-card");
    expect(cardRoot).not.toBeNull();
    expect(cardRoot?.getAttribute("class") ?? "").toMatch(/rounded-xl/);
    expect(container.querySelector(".surface-card")).toBeNull();
    expect(container.querySelector(".glass-panel")).toBeNull();
  });

  it("shows an empty state and NO fabricated rows when given no statements (default prop)", () => {
    render(<PayoutStatementsSection />);
    expect(screen.getByText("No statements yet.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("renders one row per statement with the real amount formatted as currency", () => {
    render(<PayoutStatementsSection statements={SAMPLE} />);
    expect(screen.getByText("June 2026")).toBeTruthy();
    expect(screen.getByText("$482.50")).toBeTruthy();
    expect(screen.getByText("May 2026")).toBeTruthy();
    expect(screen.getByText("$0.00")).toBeTruthy();
  });

  it("disables the Download button when a statement has no downloadUrl yet", () => {
    render(<PayoutStatementsSection statements={SAMPLE} />);
    const buttons = screen.getAllByRole("button", { name: /download/i });
    expect(buttons).toHaveLength(2);
    expect(buttons[0]).not.toBeDisabled(); // stmt-1 has a downloadUrl
    expect(buttons[1]).toBeDisabled(); // stmt-2 has downloadUrl: null
  });
});
