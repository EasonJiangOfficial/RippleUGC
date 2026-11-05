// @vitest-environment jsdom
/**
 * StatCard (plan unit 0.1) — the contract the four hand-rolled tiles it
 * replaces each depend on, and the two V2.1 rules it must not lose:
 *
 *   • the figure is ALWAYS tabular-nums (numbers must not jitter as they
 *     tick) and set in Inter, never mono (owner 2026-11-04: "This mono font
 *     just doesn't look good on this page for the cards.");
 *   • the loading placeholder is STATIC. `animate-pulse` is an infinite
 *     animation, which the design-language audit fails on ("motion is an
 *     event, never an ambience") — the original WorkspaceOverviewTiles
 *     skeleton used it, so this is the assertion that stops it coming back.
 */
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import type { SVGProps } from "react";
import { StatCard, statToneClass } from "@/components/ui/StatCard";

afterEach(cleanup);

// Lucide icons spread every prop onto the <svg>; the stub must too, or the
// aria-hidden assertions below would pass vacuously.
const Icon = (props: SVGProps<SVGSVGElement>) => <svg data-testid="icon" {...props} />;

describe("statToneClass", () => {
  it("maps each status tone to its own token", () => {
    expect(statToneClass("ok")).toContain("--color-success");
    expect(statToneClass("warn")).toContain("--color-warning");
    expect(statToneClass("danger")).toContain("--color-danger");
    expect(statToneClass("accent")).toContain("--color-primary");
  });

  it("falls back to neutral ink for neutral, undefined and a bad value", () => {
    const neutral = statToneClass("neutral");
    expect(neutral).toBe("text-themed-dim");
    expect(statToneClass()).toBe(neutral);
    expect(statToneClass("nope" as never)).toBe(neutral);
  });
});

describe("StatCard", () => {
  it("renders the label and the value, with the figure in Inter tabular numerals", () => {
    render(<StatCard label="Total posts" value={1284} />);
    const figure = screen.getByText("1284");
    expect(figure.className).not.toContain("font-mono");
    expect(figure.className).toContain("tabular-nums");
    const label = screen.getByText("Total posts");
    expect(label.className).not.toContain("font-mono");
    expect(label.className).toContain("tracking-[0.14em]");
  });

  it("tints the icon by tone and hides it from assistive tech", () => {
    render(<StatCard label="Failed" value={3} icon={Icon} tone="danger" />);
    const icon = screen.getByTestId("icon");
    expect(icon.getAttribute("class")).toContain("--color-danger");
    expect(icon.getAttribute("aria-hidden")).toBe("true");
  });

  it("carries the frame by default and drops it when bare (strip tiles own the frame)", () => {
    const { container, rerender } = render(<StatCard label="A" value={1} />);
    expect(container.firstElementChild!.className).toContain("--hairline");
    rerender(<StatCard label="A" value={1} bare />);
    expect(container.firstElementChild!.className).not.toContain("--hairline");
  });

  it("renders both layouts and the optional secondary line", () => {
    render(<StatCard label="Available" value="$412.00" sub="Ready to withdraw" layout="row" />);
    expect(screen.getByText("$412.00")).toBeTruthy();
    expect(screen.getByText("Ready to withdraw")).toBeTruthy();
  });

  it("loading: shows no value, marks itself busy, and uses NO infinite animation", () => {
    const { container } = render(<StatCard label="Views" value={999} loading />);
    expect(screen.queryByText("999")).toBeNull();
    expect(container.querySelector('[aria-busy="true"]')).toBeTruthy();
    expect(container.innerHTML).not.toContain("animate-pulse");
    expect(container.innerHTML).not.toContain("animate-spin");
  });
});
