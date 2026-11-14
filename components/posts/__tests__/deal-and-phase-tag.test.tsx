// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { DealTag } from "@/components/posts/DealTag";
import { PhaseTag } from "@/components/posts/PhaseTag";

describe("DealTag", () => {
  it("names the deal and falls back to its initial with no logo", () => {
    render(<DealTag campaign={{ id: "c1", name: "Glow Serum", color: "#e11d48", logoUrl: null }} />);
    expect(screen.getByTestId("deal-tag-c1")).toHaveAttribute("title", "Glow Serum");
    expect(screen.getByText("Glow Serum")).toBeInTheDocument();
    expect(screen.getByText("G")).toBeInTheDocument();
  });
  it("renders the no-deal answer for null and keeps the name for screen readers when hidden", () => {
    render(<DealTag campaign={null} hideName />);
    expect(screen.getByTestId("deal-tag-none")).toHaveAttribute("title", "No UGC deal");
    expect(screen.getByText("No UGC deal")).toHaveClass("sr-only");
  });
  it("defaults to the strong name; the muted tone quiets the name and keeps the tile", () => {
    const campaign = { id: "c1", name: "Glow Serum", color: "#e11d48", logoUrl: null };
    const { unmount } = render(<DealTag campaign={campaign} />);
    expect(screen.getByText("Glow Serum")).toHaveClass("text-themed", "font-medium");
    unmount();

    render(<DealTag campaign={campaign} tone="muted" />);
    const name = screen.getByText("Glow Serum");
    expect(name).toHaveClass("text-themed-muted", "font-normal");
    expect(name).not.toHaveClass("text-themed");
    expect(name).not.toHaveClass("font-medium");
    // The tile (initial fallback) is still there.
    expect(screen.getByText("G")).toBeInTheDocument();
  });
});

describe("PhaseTag", () => {
  it("uses the planner's phase label", () => {
    render(<PhaseTag phase="ERROR" />);
    expect(screen.getByTestId("phase-tag-ERROR")).toHaveTextContent("Publish error");
  });
});
