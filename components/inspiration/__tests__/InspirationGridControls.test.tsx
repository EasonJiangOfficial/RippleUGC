// @vitest-environment jsdom
/**
 * Creator filter: one option per handle (summed across platforms), and a
 * value that matches no option shows the "all" label, never a blank trigger.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { openOptions, selectedText } from "@/__tests__/helpers/select-field";
import { InspirationGridControls } from "@/components/inspiration/InspirationGridControls";

const sources = [
  { id: "tt", username: "sam", videoCount: 3 },
  { id: "ig", username: "sam", videoCount: 4 },
  { id: "x", username: "kai", videoCount: 2 },
];

function renderControls(filterCreator: string, campaignNicheId: string | null = null) {
  render(
    <InspirationGridControls
      filterCreator={filterCreator}
      onFilterCreator={() => {}}
      sortBy="recent"
      onSortBy={() => {}}
      sources={sources}
      campaignNicheId={campaignNicheId}
    />,
  );
  return screen.getByRole("combobox", { name: "Filter by creator" });
}

afterEach(cleanup);

describe("InspirationGridControls creator filter", () => {
  it("lists a handle on two platforms once, with the summed count", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const names = openOptions(renderControls("all")).map((o) => o.textContent);
    expect(names).toEqual(["All tracked creators", "Same UGC deal", "@sam (7)", "@kai (2)"]);
    expect(errors.mock.calls.flat().join(" ")).not.toMatch(/same key/);
    errors.mockRestore();
  });

  it("shows the selected handle's label", () => {
    expect(selectedText(renderControls("sam"))).toBe("@sam (7)");
  });

  it("falls back to the all label for a handle no longer in sources", () => {
    expect(selectedText(renderControls("gone"))).toBe("All tracked creators");
  });

  it("falls back to the all label for niche while there is no niche", () => {
    expect(selectedText(renderControls("niche", null))).toBe("All tracked creators");
    cleanup();
    expect(selectedText(renderControls("niche", "n1"))).toBe("Same niche");
  });
});
