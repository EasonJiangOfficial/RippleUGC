// @vitest-environment jsdom
/**
 * A creator has to be able to tell, WITHOUT pressing anything, which starter
 * changes their planner and which one only asks a question.
 *
 * Everything the agent writes goes through propose-then-confirm, so a write
 * chip is safe to press. That is exactly why the distinction has to be
 * carried by the chip and not by the consequences: the creator finds out what
 * kind it was long before anything happens, or they never find out at all.
 *
 * ⚠️ THE SIGNAL MOVED ON 2026-09-01, AND THIS FILE MOVED WITH IT. It used to
 * be a whole second component — a filled rectangle with a coloured icon tile,
 * against outlined full-radius pills. The owner read that as two sections
 * even once both groups sat under one heading (*"combine these sections why
 * are they separate and look different"*), so all starters now share one
 * shape, one border, one surface and one type size.
 *
 * ⚠️ THE SET WAS CUT FROM NINE STARTERS TO FOUR ON 2026-09-02. Owner: *"Only
 * choose four options to keep"*. The ratio changed from 4 writes / 5 questions
 * to 2 and 2 — and THE RATIO CHANGING DOES NOT MAKE THE DISTINCTION LESS
 * IMPORTANT, so every assertion below is unchanged in intent. Two writes and
 * two questions, rather than four of either kind, because four writes would
 * read as a bulk-edit tool and four questions would hide that the agent can
 * act at all.
 *
 * What this file pins is therefore the OPPOSITE PAIR, and both halves matter:
 *   - SAMENESS: every starter is the same chip, so it reads as one set.
 *   - DIFFERENCE: a write still announces itself, through a leading glyph AND
 *     through `sr-only` words, because a glyph reaches nobody using a screen
 *     reader, AND through order. Colour is deliberately NOT the assertion.
 *
 * ⛔ Do not delete this file to make a redesign pass. It is the reason a
 * future refactor cannot quietly make a destructive starter look harmless.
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

/**
 * The exact four the owner kept, in render order, with both tokens resolved.
 * Two writes then two questions.
 */
const THE_FOUR = [
  "Add 7 videos to Phrasly from the top trending Study videos this week",
  "Clear my empty planner rows that still have no videos on them",
  "What are the most popular vids for Study right now?",
  "What are the trending hooks right now?",
];

function renderStarters(
  onSelect = vi.fn(),
  { campaigns = CAMPAIGNS, niches = NICHES } = {},
) {
  render(
    <AskStarters
      actions={buildAskActionSuggestions({ campaigns, niches })}
      questions={buildAskSuggestions({ niches })}
      onSelect={onSelect}
    />,
  );
  const all = Array.from(
    document.querySelectorAll<HTMLElement>("[data-ask-suggestion]"),
  );
  return {
    onSelect,
    all,
    writes: all.filter((el) => el.dataset.askSuggestionKind === "do"),
    reads: all.filter((el) => el.dataset.askSuggestionKind === "ask"),
  };
}

describe("read and write starters are one set, and still tell apart", () => {
  it("shows exactly the four the owner kept — two writes, two questions", () => {
    const { all, writes, reads } = renderStarters();
    expect(all.map((el) => el.title)).toEqual(THE_FOUR);
    expect(writes).toHaveLength(2);
    expect(reads).toHaveLength(2);
  });

  it("still shows four chips for a creator with no UGC Deal and no niche", () => {
    // Every one of the four has to read sensibly with nothing to interpolate,
    // or the panel goes ragged on exactly the account that needs it most.
    const { all, writes, reads } = renderStarters(vi.fn(), {
      campaigns: [],
      niches: [],
    });
    expect(writes).toHaveLength(2);
    expect(reads).toHaveLength(2);
    expect(all.map((el) => el.title)).toEqual([
      "Add 7 videos to my planner from the top trending videos this week",
      "Clear my empty planner rows that still have no videos on them",
      "What are the trending hooks right now?",
      "What are the trending formats this week?",
    ]);
    for (const el of all) {
      // No dangling token, no double space where a name should have been.
      expect(el.title).not.toMatch(/undefined|null|<|\s{2,}/);
    }
  });

  it("gives every starter the same shape and surface — one set, not two", () => {
    const { all } = renderStarters();
    expect(all.length).toBeGreaterThan(1);
    // The owner's complaint was two visual languages. Assert there is one:
    // same radius, same border, same fill, on every chip.
    for (const el of all) {
      expect(el.className).toContain("rounded-lg");
      expect(el.className).not.toContain("rounded-full");
      expect(el.className).toContain("border-themed");
      expect(el.className).toContain("surface-secondary");
    }
    const shapes = new Set(all.map((el) => el.className));
    expect(shapes.size).toBe(1);
  });

  it("marks a write with a leading glyph the questions do not have", () => {
    const { writes, reads } = renderStarters();
    for (const el of writes) {
      expect(el.querySelector("[data-ask-suggestion-writes-glyph]")).not.toBeNull();
    }
    for (const el of reads) {
      expect(el.querySelector("[data-ask-suggestion-writes-glyph]")).toBeNull();
    }
  });

  it("says 'writes to your planner' to a screen reader, which cannot see a glyph", () => {
    const { writes, reads } = renderStarters();
    for (const el of writes) {
      expect(el.textContent).toMatch(/writes to your planner/i);
    }
    for (const el of reads) {
      expect(el.textContent).not.toMatch(/writes to your planner/i);
    }
  });

  it("puts the writes first, so order carries the difference too", () => {
    const { all } = renderStarters();
    const kinds = all.map((el) => el.dataset.askSuggestionKind);
    const lastWrite = kinds.lastIndexOf("do");
    const firstRead = kinds.indexOf("ask");
    expect(lastWrite).toBeLessThan(firstRead);
  });

  it("anchors the Confirm promise on the glyph, not on a position", () => {
    renderStarters();
    const promise = screen.getByText(/nothing changes until you press Confirm/i);
    // It has to name the mark. "The cards above" would read onto the
    // questions now that nothing separates the two kinds on screen — and with
    // only four chips the two kinds sit even closer together.
    expect(promise.textContent).toMatch(/calendar mark/i);
  });

  it("submits a write chip's sentence verbatim — no sr-only text, no clamp", async () => {
    const onSelect = vi.fn();
    const { writes } = renderStarters(onSelect);
    const add = writes.find((el) => el.title.startsWith("Add "))!;
    await userEvent.click(add);
    expect(onSelect).toHaveBeenCalledWith(add.title);
    expect(onSelect.mock.calls[0][0]).toContain("Phrasly");
    expect(onSelect.mock.calls[0][0]).not.toContain("…");
    expect(onSelect.mock.calls[0][0]).not.toMatch(/writes to your planner/i);
  });
});
