// @vitest-environment jsdom
/**
 * The executable half of the PACKING rule in
 * components/settings/SettingsLayout.tsx.
 *
 * The settings page has now been reported for "weird gaps" three times. The
 * first two fixes both attacked the wrong half of the problem:
 *
 *   - Fix 1 stretched the short card to its neighbour's height, and a 400px
 *     card holding one toggle is worse than the gap it filled.
 *   - Fix 2 (#1442) banned the stretch, which was right, and then ACCEPTED
 *     the ragged bottom as the price. The owner does not accept that price.
 *
 * A fixed two-column grid can only ever produce one of those two outcomes,
 * because every one of its rows starts level: the short cell either stretches
 * or it ends early. There is no third option INSIDE a grid row.
 *
 * The third option is to stop having rows. `SettingsColumns` is a CSS
 * multi-column flow, so a column CONTINUES with the next card instead of
 * waiting for its neighbour — the browser balances the columns and the
 * bottoms come out level without a single card being stretched.
 *
 * These assertions pin the three properties that make that true, so a fourth
 * author cannot quietly put a `grid-cols-2` row back.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";

import {
  SettingsColumns,
  SettingsStack,
} from "@/components/settings/SettingsLayout";

const FACETS = [
  "CreatorSettingsSections",
  "CommunitySettingsSections",
  "BrandSettingsSections",
] as const;

function facetSource(name: string): string {
  // process.cwd() and not import.meta.url: the repo's source guards all
  // read from the CWD, and a cross-worktree run must audit the tree it is in.
  return readFileSync(
    path.resolve(process.cwd(), "components/settings", `${name}.tsx`),
    "utf8",
  );
}

describe("SettingsColumns packs a column instead of starting every row level", () => {
  it("lays its children out as a multi-column FLOW, not as grid rows", () => {
    const { container } = render(
      <SettingsColumns>
        <div>a</div>
        <div>b</div>
      </SettingsColumns>,
    );
    const el = container.firstElementChild as HTMLElement;
    expect(el).toBeTruthy();

    // The packing property itself: from `lg` up the group is a CSS
    // multi-column container. This is what lets column 1 continue with the
    // next card rather than leaving air under a short one.
    expect(el.className).toMatch(/(^|\s|:)lg:columns-2(\s|$)/);

    // ...and a card is never split across the column break. Without this the
    // packing is worse than the gap: half a card at the bottom of column 1.
    expect(el.className).toContain("break-inside-avoid");

    // NO compensating negative bottom margin. This was written as `-mb-4`
    // first and it silently deleted the gap BELOW the group: a browser trims
    // the trailing margin at the bottom of a column, so the group's height
    // never included the last card's `mb-4`, and the -16px then collapsed
    // against the next row's `space-y-4` +16px to exactly 0. Measured in
    // Chromium: the next full-width card sat flush against this group.
    expect(el.className).not.toMatch(/(^|\s)-mb-/);
  });

  it("never equalises heights — no grid row, no stretch", () => {
    const { container } = render(
      <SettingsColumns>
        <div>a</div>
      </SettingsColumns>,
    );
    const cls = (container.firstElementChild as HTMLElement).className;

    // A grid is the shape that forces every row to start level, which is the
    // whole defect. If this ever comes back, so does the ragged bottom.
    expect(cls).not.toMatch(/grid-cols-[2-9]/);
    // And the no-stretch ruling from #1442 is not being reverted here.
    expect(cls).not.toContain("items-stretch");
  });

  it("leaves NO hole where a card rendered null", () => {
    // AutoEditingCard renders null for a creator with no assigned editor, and
    // CreatorAlertEmailCard renders null for a manager. In a grid that is an
    // empty CELL. In a flow it is simply absent.
    const Nothing = () => null;
    const { container } = render(
      <SettingsColumns>
        <Nothing />
        <div data-testid="survivor">b</div>
      </SettingsColumns>,
    );
    const group = container.firstElementChild as HTMLElement;
    expect(group.children).toHaveLength(1);
    expect(group.children[0].getAttribute("data-testid")).toBe("survivor");
  });

  it("still stacks to ONE column below `lg`, so 390 is unaffected", () => {
    const { container } = render(
      <SettingsColumns>
        <div>a</div>
      </SettingsColumns>,
    );
    const cls = (container.firstElementChild as HTMLElement).className;
    // Unprefixed `columns-1` is the mobile base; the 2-up only starts at `lg`.
    expect(cls).toMatch(/(^|\s)columns-1(\s|$)/);
  });

  it("SettingsStack is untouched — facets still stack at gap-4", () => {
    const { container } = render(
      <SettingsStack>
        <div>a</div>
      </SettingsStack>,
    );
    expect((container.firstElementChild as HTMLElement).className).toContain(
      "space-y-4",
    );
  });
});

describe("no facet keeps a fixed two-column pair row", () => {
  for (const name of FACETS) {
    it(`${name} packs its form cards and has no SettingsPair left`, () => {
      const src = facetSource(name);

      // SettingsPair is the wrapper that could only stretch-or-gap: a fixed
      // 2-col grid row, so its shorter cell always ended early. Gone.
      expect(src).not.toContain("SettingsPair");

      // And nothing hand-rolled one to replace it.
      expect(src).not.toMatch(/grid-cols-1 items-start gap-4 lg:grid-cols-2/);

      // The facet actually packs.
      expect(src).toContain("SettingsColumns");
    });
  }

  it("Creator keeps its three short preference cards in a SHARE ROW", () => {
    // Not packed, and this is measured rather than stylistic: at 1440 the
    // three-up row is 185.5px tall with 67.5px ragged, and the same three
    // cards packed at 2 columns are 251.1px tall with an 82.4px spread.
    // Packing loses on both counts because three short cards already get a
    // column each. See rule 3 in ../SettingsLayout.tsx.
    const src = facetSource("CreatorSettingsSections");
    expect(src).toContain("<SettingsShareRow>");
    expect(src).toMatch(/SettingsShareRow>[\s\S]{0,4000}AutoEditingCard/);
  });

  it("Brand folds its short cards INTO the packed group, not below it", () => {
    // Brand's form group is only two cards and Program Details (867px)
    // dominates Brand Colors (467px). Packing cannot fix a two-card group —
    // "balanced" and "one per column" are the same split — so the three short
    // program cards join the group to give column 2 something to continue
    // with. That is what takes the 400px void down to 26px.
    const src = facetSource("BrandSettingsSections");
    expect(src).not.toContain("SettingsShareRow");
    const group = src.slice(
      src.indexOf("<SettingsColumns>"),
      src.indexOf("</SettingsColumns>"),
    );
    for (const card of [
      "PayoutCycleCard",
      "ApprovalModeCard",
      "RequiredPlatformsCard",
      "Brand Colors",
    ]) {
      expect(group).toContain(card);
    }
    // Brand Colors is LAST, so it lands in column 2 rather than stacking
    // under Program Details and re-creating the void.
    expect(group.indexOf("Brand Colors")).toBeGreaterThan(
      group.indexOf("RequiredPlatformsCard"),
    );
  });
});
