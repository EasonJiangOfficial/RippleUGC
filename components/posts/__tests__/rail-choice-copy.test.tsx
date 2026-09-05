// @vitest-environment jsdom
/**
 * ⛳ THE RAIL CONTROL'S COPY AND ITS WEIGHT — the two owner rulings of
 * 2026-09-01 about the strip that sits at the top of every compose surface.
 *
 *   · *"also remove the subtext of 'the partner warms the account up and posts
 *     by hand'"*
 *   · *"make these toggles more noticible theyre too small and have no color
 *     or differentiation"*
 *
 * WHAT SURVIVES THE FIRST CUT, AND WHY IT IS NOT SYMMETRIC. The boosted line
 * restated what the selected segment already says, so it went. The NORMAL line
 * says something the label does NOT carry — that auto-warm-up is not included,
 * and what to do about a newer account — so it stays. A test that asserted
 * "no note on either side" would quietly delete owner-requested guidance
 * (2026-08-29), which is why this file asserts each side separately.
 *
 * ⛔ AND IT IS STILL A SEGMENTED CONTROL, NOT A SWITCH (owner, 2026-08-31:
 * *"It should not be like a switch toggle"*). Both labels stay on screen in
 * both states, and the unselected one must not read as disabled.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";

import { PostRailChoice } from "@/components/posts/PostRailChoice";

const SUBTEXT = /warms the account up and posts by hand/i;

describe("PostRailChoice copy", () => {
  it("prints no subtext under the control on the BOOSTED rail", () => {
    render(
      <PostRailChoice boostLive rail="BOOSTED" onRailChange={vi.fn()} />,
    );

    expect(screen.queryByText(SUBTEXT)).toBeNull();
    // Both rails are still on screen: this is a choice, not a switch.
    expect(screen.getByText("Boosted")).toBeTruthy();
    expect(screen.getByText("Normal posting")).toBeTruthy();
  });

  it("keeps the NORMAL rail's warm-up advice, which the label does not carry", () => {
    render(
      <PostRailChoice boostLive rail="NORMAL" onRailChange={vi.fn()} />,
    );

    expect(screen.getByTestId("normal-rail-warmup-note").textContent).toContain(
      "auto-warm-up is not included",
    );
    expect(screen.queryByText(SUBTEXT)).toBeNull();
  });

  it("wears the emphasised geometry, and only the SELECTED boosted segment takes the boosted colour", () => {
    const { rerender } = render(
      <PostRailChoice boostLive rail="BOOSTED" onRailChange={vi.fn()} />,
    );

    // 44px is the shell's mobile touch target; the owner's complaint was that
    // this control is too small to notice.
    const boosted = screen.getByText("Boosted").closest("label")!;
    expect(boosted.className).toContain("min-h-11");
    // Blue means BOOSTED across this product, so only this segment gets it.
    expect(boosted.className).toContain("bg-[var(--color-primary)]");

    rerender(<PostRailChoice boostLive rail="NORMAL" onRailChange={vi.fn()} />);
    const normal = screen.getByText("Normal posting").closest("label")!;
    expect(normal.className).not.toContain("bg-[var(--color-primary)]");
    // ⛔ The unselected segment is the other CHOICE, never a disabled control.
    expect(screen.getByText("Boosted").closest("label")!.className).toContain(
      "text-themed",
    );
  });
});
