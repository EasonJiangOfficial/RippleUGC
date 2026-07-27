/**
 * Sentence-per-line script formatting (lib/planner/script-sentences.ts).
 *
 * The planner slideout's Script field normalizes on BLUR and PASTE only
 * (never per keystroke — that would jump the cursor while typing). This
 * suite pins the pure helper's behavior in isolation.
 */
import { describe, it, expect } from "vitest";
import { normalizeScriptSentences } from "@/lib/planner/script-sentences";

describe("normalizeScriptSentences", () => {
  it("empty input stays empty", () => {
    expect(normalizeScriptSentences("")).toBe("");
  });

  it("single sentence with no terminal punctuation is left as-is", () => {
    expect(normalizeScriptSentences("Hook the viewer in the first second")).toBe(
      "Hook the viewer in the first second",
    );
  });

  it("splits multiple sentences (period) onto their own lines", () => {
    expect(normalizeScriptSentences("Hello world. This is a test.")).toBe(
      "Hello world.\nThis is a test.",
    );
  });

  it("splits on ! and ? terminators too", () => {
    expect(
      normalizeScriptSentences("Wait, really? No way! Yes way."),
    ).toBe("Wait, really?\nNo way!\nYes way.");
  });

  it("collapses extra whitespace between sentences into the line break", () => {
    expect(normalizeScriptSentences("Hello.   World.")).toBe("Hello.\nWorld.");
  });

  it("preserves intentional newlines the user already typed", () => {
    expect(
      normalizeScriptSentences("Hook line.\n\nSecond paragraph. More text."),
    ).toBe("Hook line.\n\nSecond paragraph.\nMore text.");
  });

  it("a line that is already one sentence per line is untouched", () => {
    const already = "Hook line.\nSecond line.\nThird line.";
    expect(normalizeScriptSentences(already)).toBe(already);
  });

  it("is idempotent — formatting an already-formatted script is a no-op", () => {
    const once = normalizeScriptSentences(
      "Hook line. Second sentence! Third one? Fourth.",
    );
    const twice = normalizeScriptSentences(once);
    expect(twice).toBe(once);
  });

  it("abbreviations are not handled specially (simple heuristic, pinned)", () => {
    // A period after "Dr" still reads as a sentence boundary — accepted
    // imprecision, pinned here rather than "fixed" with an abbreviation list.
    expect(normalizeScriptSentences("Dr. Smith said hi. Then left.")).toBe(
      "Dr.\nSmith said hi.\nThen left.",
    );
  });

  it("preserves a trailing newline typed by the user", () => {
    expect(normalizeScriptSentences("Hello world.\n")).toBe("Hello world.\n");
  });

  it("preserves leading/trailing blank lines as paragraph spacers", () => {
    expect(normalizeScriptSentences("\nHook line.\n")).toBe("\nHook line.\n");
  });

  it("trims stray spaces introduced around a split point", () => {
    expect(normalizeScriptSentences("Hello world.  This is a test.")).toBe(
      "Hello world.\nThis is a test.",
    );
  });
});
