// @vitest-environment jsdom
/**
 * WorkspaceOverviewTiles — the band's own border must close regardless of
 * tile count (owner: "fix this ui theres no border ... regardless of how
 * many tiles it holds"). Proven at the CONTAINER, not by hardcoding a
 * border on the Nth child — a ragged last row (tile count not a multiple of
 * the columns option) is exactly the case that broke before this fix.
 */
import { describe, it, expect } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { Video } from "lucide-react";
import { WorkspaceOverviewTiles } from "@/components/workspace/dashboard/WorkspaceOverviewTiles";
import type { WorkspaceOverviewTile } from "@/components/workspace/dashboard/types";

function tiles(n: number): WorkspaceOverviewTile[] {
  return Array.from({ length: n }, (_, i) => ({
    label: `Tile ${i + 1}`,
    value: i,
    icon: Video,
  }));
}

describe("WorkspaceOverviewTiles", () => {
  it("closes the band via the CONTAINER (hairline-filled grid, not a divide-x/y child rule) even with a ragged last row", () => {
    // 7 tiles in an 8-column band — a ragged trailing cell, the exact shape
    // that previously left the right edge of a short last row unclosed.
    const { container } = render(<WorkspaceOverviewTiles tiles={tiles(7)} columns={8} />);
    const grid = container.querySelector(".grid");
    expect(grid).toBeTruthy();
    // The container itself carries the closing fill — not a per-child border.
    expect(grid!.className).toContain("bg-[var(--hairline)]");
    expect(grid!.className).not.toContain("divide-x");
    expect(grid!.className).not.toContain("divide-y");
  });

  it("NEVER forces 7 or 8 tiles into a single row (owner: 'it's too cramped')", () => {
    // An `xl:grid-cols-8` band gives each tile ~150px at 1440 — less after the
    // icon and padding — which broke labels mid-phrase ("AVG EDIT / TIME"),
    // wrapped the figure under its own label, and ran the widest tile
    // ("EARNED (30D) $31.50") past the right edge. Four wide is the cap, so 8
    // reflows to a clean 4x2. jsdom has no layout, so the GRID DEFINITION is
    // the assertable thing — which is fine, because the definition is the bug.
    for (const columns of [7, 8] as const) {
      const { container } = render(
        <WorkspaceOverviewTiles tiles={tiles(columns)} columns={columns} />,
      );
      const grid = container.querySelector(".grid")!;
      expect(grid.className).not.toContain("grid-cols-7");
      expect(grid.className).not.toContain("grid-cols-8");
      expect(grid.className).toContain("grid-cols-4");
      // Still two-up at 390px, never one giant column or a squeezed four.
      expect(grid.className).toContain("grid-cols-2");
      cleanup();
    }
  });

  it("renders every tile's label and value regardless of count", () => {
    const { getByText } = render(<WorkspaceOverviewTiles tiles={tiles(8)} columns={8} />);
    for (let i = 1; i <= 8; i++) {
      expect(getByText(`Tile ${i}`)).toBeInTheDocument();
    }
  });
});
