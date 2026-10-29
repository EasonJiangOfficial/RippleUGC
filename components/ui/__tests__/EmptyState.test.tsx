// @vitest-environment jsdom
/**
 * EmptyState (plan unit 0.4) — promoted from components/inspiration/EmptyState.
 *
 * The two assertions that matter are the ones the design-language audit
 * (e2e/visual/design-language-audit.mjs) enforces in a browser and cannot
 * enforce here, so they are pinned at the source instead:
 *
 *   A. Graticule rule — sub-display text never sits on the grid unshielded.
 *      The description is the one body-copy leaf on this panel, so it must
 *      carry `.shield`.
 *   C. Motion is an event — the retired `pulsing` prop was a framer-motion
 *      `repeat: Infinity` glow, exactly the ambient loop the audit fails on.
 *      This asserts the whole panel is animation-free.
 */
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import type { SVGProps } from "react";
import { EmptyState } from "@/components/ui/EmptyState";

afterEach(cleanup);

// Lucide icons spread every prop onto the <svg>; the stub must too, or the
// aria-hidden assertions below would pass vacuously.
const Icon = (props: SVGProps<SVGSVGElement>) => <svg data-testid="icon" {...props} />;

describe("EmptyState", () => {
  it("renders the headline, the copy, and an optional CTA link", () => {
    render(
      <EmptyState
        icon={Icon}
        title="No campaigns to track yet"
        description="Create a campaign first, then add competitor accounts."
        action={{ label: "Go to Campaigns", href: "/campaigns" }}
      />,
    );
    expect(screen.getByRole("heading", { name: "No campaigns to track yet" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Go to Campaigns" }).getAttribute("href")).toBe(
      "/campaigns",
    );
    expect(screen.getByTestId("icon").getAttribute("aria-hidden")).toBe("true");
  });

  it("omits the CTA when no action is given", () => {
    render(<EmptyState title="Nothing here" description="Yet." />);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("without a description the headline stands alone: no empty shield plate", () => {
    const { container } = render(<EmptyState title="No creators picked for Gym reels yet" />);
    expect(screen.getByRole("heading", { name: "No creators picked for Gym reels yet" })).toBeTruthy();
    expect(container.querySelector("p")).toBeNull();
    expect(container.querySelector(".shield")).toBeNull();
  });

  it("is a display surface on the graticule", () => {
    const { container } = render(<EmptyState title="Nothing here" description="Yet." />);
    const panel = container.firstElementChild as HTMLElement;
    expect(panel.className).toContain("surface-display");
    expect(panel.className).toContain("graticule");
  });

  it("A · shields the body copy so the grid never runs under sub-display text", () => {
    render(<EmptyState title="Nothing here" description="Body copy on the grid." />);
    expect(screen.getByText("Body copy on the grid.").className).toContain("shield");
  });

  it("C · the signal trace is static — no animation anywhere on the panel", () => {
    const { container } = render(
      <EmptyState
        title="Still gathering trends"
        description="Nothing has landed in this range yet."
        action={{ label: "Widen the range", href: "/inspiration" }}
      />,
    );
    expect(container.innerHTML).not.toContain("animate-");
    expect(container.querySelector("svg[aria-hidden='true'] polyline")).toBeTruthy();
  });
});
