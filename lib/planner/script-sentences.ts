/**
 * Sentence-per-line formatting for the planner slideout's Script field
 * (owner request 2026-07-22: "when it detects sentences it breaks it up
 * into one sentence per line").
 *
 * Pure and side-effect free by design — the component wires this on BLUR
 * and PASTE only, never per keystroke, so the textarea's cursor position
 * never jumps mid-type (rewriting `value` on every keystroke would fight
 * the caret).
 *
 * Deliberately simple: splits on ./!/? followed by whitespace. This does
 * NOT special-case abbreviations ("Dr. Smith" still reads as a sentence
 * boundary) — accepted imprecision, pinned in the test suite rather than
 * "fixed" with an abbreviation list that would just move the false
 * positives elsewhere.
 */

/**
 * Splits a single line (no embedded newlines) into one sentence per
 * entry. A blank/whitespace-only line is returned unchanged (as its own
 * single entry) so intentional paragraph-spacer lines are never touched.
 */
function splitLineIntoSentences(line: string): string[] {
  if (line.trim() === "") return [line];
  const parts = line
    .split(/(?<=[.!?])\s+(?=\S)/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return parts.length > 0 ? parts : [line];
}

/**
 * Reflows `input` so each sentence sits on its own line, while preserving
 * every newline the user already typed (blank lines, paragraph breaks,
 * leading/trailing newlines all pass through untouched — only the text
 * WITHIN each existing line is split on sentence boundaries).
 *
 * Idempotent: running this on already-formatted text (one sentence per
 * line) returns the same text unchanged.
 */
export function normalizeScriptSentences(input: string): string {
  if (!input) return input;
  return input
    .split("\n")
    .flatMap((line) => splitLineIntoSentences(line))
    .join("\n");
}
