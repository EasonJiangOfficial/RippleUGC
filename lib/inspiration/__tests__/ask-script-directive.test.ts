/**
 * A pasted link's transcript reaches the model, WITH instructions for both
 * things people do with it.
 *
 * ═══ WHY THIS IS NOT A CLASSIFIER TEST ═════════════════════════════════════
 * The pasted-link pipeline always worked: a TikTok/Instagram link in the
 * question is detected, fetched (TikTok via RapidAPI), transcribed, and the
 * spoken words placed in the prompt as a `transcript:` field. What was missing
 * was any INSTRUCTION — `AskIntent.aspect` was computed and had zero
 * consumers, so the agent got the script and was never told to hand it back.
 *
 * The first five fixes tried to decide verbatim-vs-author in TypeScript. Each
 * round, review found real requests it inverted:
 *
 *   "write me a script"                          -> author
 *   "write OUT the script"                       -> dictate   (same verb)
 *   "generate a transcript"                      -> retrieve  (creation verb)
 *   "write me captions for this"                 -> author    (retrieval noun)
 *   "from the transcript write me a caption"     -> author    (noun as SOURCE)
 *   "take the transcript and turn it into a script" -> author (no listed verb)
 *
 * Owner ruling: "it should understand any wording and the context." So the
 * decision moved OUT of regex and into the prompt, where the model resolves it
 * the way it resolves every other ambiguity. These tests therefore pin the
 * CONTRACT — the transcript and both branches of guidance are present, on
 * every resolved link — and deliberately assert nothing about phrasing.
 */
import { describe, it, expect } from "vitest";
import { buildAskUserPrompt, ASK_LINKED_VIDEO_NOTE } from "@/lib/inspiration/ask";

const VIDEO_BLOCK = [
  "[Provided video 1] platform=TIKTOK creator=@someone",
  "    url: https://www.tiktok.com/@someone/video/123",
  "    caption: a caption",
  "    transcript: stop scrolling if you want more clients this month",
  "    stats: 1,000 views, 10 likes",
].join("\n");

describe("a resolved link brings its transcript and its instructions", () => {
  it("attaches the note whenever a link resolved, whatever the question", () => {
    // The point of the rewrite: phrasing no longer gates anything. Retrieval,
    // authoring, dictation and transformation all get the same context.
    for (const question of [
      "whats the script for this",
      "give me the transcript",
      "transcribe this",
      "write out the script",
      "write me a script based on this",
      "write me some captions for this video",
      "from the transcript write me a caption",
      "take the transcript and turn it into a script",
      "why did this do so well",
    ]) {
      const prompt = buildAskUserPrompt(question, [], [VIDEO_BLOCK]);
      expect(prompt, `"${question}" should carry the note`).toContain(
        ASK_LINKED_VIDEO_NOTE,
      );
      expect(prompt, `"${question}" should carry the words`).toContain(
        "stop scrolling if you want more clients",
      );
    }
  });

  it("stays out entirely when no link resolved", () => {
    // Nothing to point at — the corpus path answers this normally, and an
    // instruction about "the transcript above" would reference nothing.
    const prompt = buildAskUserPrompt("what script should I write", ["corpus"], []);
    expect(prompt).not.toContain(ASK_LINKED_VIDEO_NOTE);
  });

  it("gives the model ALL THREE behaviours, not a false binary", () => {
    // A note that only described verbatim return would re-introduce the
    // inversion the classifier caused: creative asks would dump the source.
    expect(ASK_LINKED_VIDEO_NOTE).toMatch(/VERBATIM/);
    expect(ASK_LINKED_VIDEO_NOTE).toMatch(/source material/i);
    // …and tells it to judge from the whole question, which is the actual
    // owner requirement ("understand any wording and the context").
    expect(ASK_LINKED_VIDEO_NOTE).toMatch(/not from single keywords/i);

    /* THE THIRD BRANCH. The note attaches to EVERY resolved link, including
       "why did this blow up" — which is neither a request for the words nor a
       request to write. With only two branches on offer the model is pushed
       to pick one of them for a plain analysis question, and both are wrong:
       it dumps the transcript, or it writes a script nobody asked for. */
    expect(ASK_LINKED_VIDEO_NOTE).toMatch(/answer the question that was asked/i);
    expect(ASK_LINKED_VIDEO_NOTE).toMatch(/asked for analysis/i);
  });

  it("forbids inventing a transcript that is missing", () => {
    // The one hard rule that must survive any rewording of the note: a
    // fabricated transcript is worse than an honest gap, because the user is
    // going to reuse these words as a real script.
    expect(ASK_LINKED_VIDEO_NOTE).toMatch(/empty or missing/i);
    expect(ASK_LINKED_VIDEO_NOTE).toMatch(/rather than inventing/i);
  });

  it("orders the note AFTER the transcript it refers to", () => {
    const prompt = buildAskUserPrompt("script for this", [], [VIDEO_BLOCK]);
    // "the `transcript:` field ... above" is only true in this order.
    expect(prompt.indexOf(VIDEO_BLOCK)).toBeLessThan(
      prompt.indexOf(ASK_LINKED_VIDEO_NOTE),
    );
  });
});
