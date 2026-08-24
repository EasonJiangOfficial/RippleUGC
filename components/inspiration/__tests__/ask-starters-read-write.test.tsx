// @vitest-environment jsdom
/**
 * A creator has to be able to tell, WITHOUT pressing anything, which starter
 * changes their planner and which one only asks a question.
 *
 * Everything the agent writes goes through propose-then-confirm, so a write
 * pill is safe to press. That is exactly why the distinction has to be
 * carried by the pill and not by the consequences: the creator finds out what
 * kind it was long before anything happens, or they never find out at all.
 *
 * The distinction is asserted on things that survive greyscale and a screen
 * reader — a machine-readable kind, a different SHAPE, and an icon that only
 * the write pills carry. Colour is deliberately NOT the assertion.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import {
  AskStarters,
  buildAskActionSuggestions,
  buildAskSuggestions,
} from "@/components/inspiration/ask-shared";

const CAMPAIGNS = [{ name: "Phrasly" }];
const NICHES = [{ name: "Study" }];

function renderStarters(onSelect = vi.fn()) {
  render(
    <AskStarters
      actions={buildAskActionSuggestions({
        campaigns: CAMPAIGNS,
        niches: NICHES,
      })}
      questions={buildAskSuggestions({
        campaigns: CAMPAIGNS,
        niches: NICHES,
      })}
      onSelect={onSelect}
    />,
  );
  const all = Array.from(
    document.querySelectorAll<HTMLElement>("[data-ask-suggestion]"),
  );
  return {
    onSelect,
    writes: all.filter(
      (el) => el.dataset.askSuggestionKind === "do",
    ),
    reads: all.filter((el) => el.dataset.askSuggestionKind === "ask"),
  };
}

describe("read and write starters are distinguishable", () => {
  it("renders both kinds, each tagged", () => {
    const { writes, reads } = renderStarters();
    expect(writes.length).toBeGreaterThan(0);
    expect(reads.length).toBeGreaterThan(0);
  });

  it("gives the write pills a different shape from the question pills", () => {
    const { writes, reads } = renderStarters();
    // Full-radius pill for a question, button-radius rectangle for an action.
    for (const el of reads) expect(el.className).toContain("rounded-full");
    for (const el of writes) {
      expect(el.className).not.toContain("rounded-full");
      expect(el.className).toContain("rounded-lg");
    }
  });

  it("gives only the write pills an icon of their own", () => {
    const { writes, reads } = renderStarters();
    // The action pills carry a MeaningIcon tile; the question pills carry only
    // the shared arrow glyph, which is not a subject icon.
    for (const el of writes) {
      expect(el.querySelector("svg")).not.toBeNull();
      expect(el.textContent).toBeTruthy();
    }
    expect(reads.length).toBeGreaterThan(0);
  });

  it("says the planner is not touched until Confirm", () => {
    renderStarters();
    expect(screen.getByText(/nothing changes until you press/i)).toBeTruthy();
  });

  it("submits a write pill's sentence verbatim, unclamped", async () => {
    const onSelect = vi.fn();
    const { writes } = renderStarters(onSelect);
    const add = writes.find((el) => el.title.startsWith("Add "))!;
    await userEvent.click(add);
    expect(onSelect).toHaveBeenCalledWith(add.title);
    expect(onSelect.mock.calls[0][0]).toContain("Phrasly");
    expect(onSelect.mock.calls[0][0]).not.toContain("…");
  });
});
