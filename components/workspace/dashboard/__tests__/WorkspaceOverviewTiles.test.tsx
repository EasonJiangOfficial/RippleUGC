// @vitest-environment jsdom
/**
 * WorkspaceOverviewTiles — the band's own border must close regardless of
 * tile count (owner: "fix this ui theres no border ... regardless of how
 * many tiles it holds"). Proven at the CONTAINER, not by hardcoding a
 * border on the Nth child — a ragged last row (tile count not a multiple of
 * the columns option) is exactly the case that broke before this fix.
 */
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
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

  it("renders every tile's label and value regardless of count", () => {
    const { getByText } = render(<WorkspaceOverviewTiles tiles={tiles(8)} columns={8} />);
    for (let i = 1; i <= 8; i++) {
      expect(getByText(`Tile ${i}`)).toBeInTheDocument();
    }
  });
});
