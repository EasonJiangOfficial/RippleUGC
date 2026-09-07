/**
 * Filter extraction — free text → `findScripts` filters, plus the proposal
 * marker that carries a stored proposal id back to the browser.
 *
 * Pure module, so these are plain unit tests with no mocks at all. The point
 * of the file is the NEGATIVE cases: every one of these parsers is allowed to
 * return "I found nothing", and that answer is almost always safer than a
 * guess — a wrong `creatorHandles` turns into a mandatory `username IN (…)`
 * and returns zero rows, and a wrong `limit` silently answers a different
 * question.
 */
import { describe, it, expect } from "vitest";
import {
  extractAskCreatorHandles,
  extractAskPlatform,
  extractAskQuantity,
  formatAskProposalMarker,
  extractAskProposalMarker,
  MAX_ASK_FILTER_HANDLES,
} from "@/lib/inspiration/ask-intent";

describe("extractAskCreatorHandles", () => {
  it("finds an at-mention and a bare underscored handle", () => {
    expect(extractAskCreatorHandles("pull @lj_tradez scripts")).toEqual([
      "lj_tradez",
    ]);
    expect(extractAskCreatorHandles("what is lj_tradez posting")).toEqual([
      "lj_tradez",
    ]);
  });

  it("dedupes the same handle written both ways", () => {
    expect(extractAskCreatorHandles("@lj_tradez vs LJ_Tradez")).toEqual([
      "lj_tradez",
    ]);
  });

  it("finds nothing in an ordinary question", () => {
    expect(extractAskCreatorHandles("what scripts are working this week")).toEqual(
      [],
    );
    // ⛳ A bare single word is NOT guessed at — see the doc comment. A wrong
    // handle returns zero rows, which is worse than no handle filter.
    expect(extractAskCreatorHandles("show me hormozi scripts")).toEqual([]);
  });

  it("strips a trailing sentence dot from an at-mention", () => {
    expect(extractAskCreatorHandles("look at @some.creator.")).toEqual([
      "some.creator",
    ]);
  });

  it("is bounded, so a pasted list cannot blow up the IN clause", () => {
    const many = Array.from({ length: 20 }, (_, i) => `@h_${i}`).join(" ");
    expect(extractAskCreatorHandles(many)).toHaveLength(MAX_ASK_FILTER_HANDLES);
  });
});

describe("extractAskPlatform", () => {
  it("narrows to the one platform named", () => {
    expect(extractAskPlatform("best tiktok scripts")).toBe("TIKTOK");
    expect(extractAskPlatform("my IG scripts")).toBe("INSTAGRAM");
    expect(extractAskPlatform("youtube hooks")).toBe("YOUTUBE");
  });

  it("declines to narrow when TWO platforms are named", () => {
    // "compare my tiktok and instagram scripts" is a request for both;
    // picking the first would answer a different question.
    expect(
      extractAskPlatform("compare my tiktok and instagram scripts"),
    ).toBeUndefined();
  });

  it("declines when none is named", () => {
    expect(extractAskPlatform("what scripts are working")).toBeUndefined();
  });

  it("does not read 'reels' or 'shorts' as a platform", () => {
    expect(extractAskPlatform("show me the best reels")).toBeUndefined();
    expect(extractAskPlatform("what shorts are working")).toBeUndefined();
  });
});

describe("extractAskQuantity", () => {
  it("reads the count the question asked for", () => {
    expect(extractAskQuantity("give me the top 10 scripts")).toBe(10);
    expect(extractAskQuantity("5 hooks please")).toBe(5);
  });

  /**
   * ⛳ THE COLLISION THIS PARSER EXISTS TO AVOID. ./ask-time.ts owns durations;
   * reading "the last 7 days" as `limit: 7` would silently truncate the answer
   * to seven rows on every time-scoped question.
   */
  it("never reads a duration as a count", () => {
    expect(extractAskQuantity("scripts from the last 7 days")).toBeUndefined();
    expect(extractAskQuantity("the past 3 weeks")).toBeUndefined();
    expect(extractAskQuantity("over 6 months")).toBeUndefined();
  });

  it("takes the count when a question carries BOTH", () => {
    expect(extractAskQuantity("top 12 scripts from the last 30 days")).toBe(12);
  });

  it("is undefined when no number is named, leaving findScripts on its default", () => {
    expect(extractAskQuantity("what scripts are working")).toBeUndefined();
  });

  it("does not clamp — findScripts reports an over-large request out loud", () => {
    expect(extractAskQuantity("give me 500 scripts")).toBe(500);
  });
});

describe("the proposal marker", () => {
  const id = "0f9c1b2a-3d4e-4f50-8a61-7b2c3d4e5f60";

  it("round-trips an id and never leaves it in the reader's text", () => {
    const answer = `Here are three.${formatAskProposalMarker(id)}`;
    expect(extractAskProposalMarker(answer)).toEqual({
      text: "Here are three.",
      proposalId: id,
    });
  });

  it("leaves an ordinary answer untouched", () => {
    expect(extractAskProposalMarker("Just an answer.")).toEqual({
      text: "Just an answer.",
      proposalId: null,
    });
  });

  it("survives a null/empty answer", () => {
    expect(extractAskProposalMarker(null)).toEqual({ text: "", proposalId: null });
  });

  /**
   * A marker that is not a UUID is not a proposal id. It must not be lifted
   * out — the id goes straight into a Redis key lookup, and inventing one from
   * arbitrary answer text is how a model-written string becomes a store query.
   */
  it("ignores a marker that is not a real id", () => {
    const answer = "Text.\n\n[[ripple-proposal:not-a-uuid]]";
    expect(extractAskProposalMarker(answer).proposalId).toBeNull();
  });

  it("only reads a marker at the END, where the worker puts it", () => {
    const answer = `Text.${formatAskProposalMarker(id)}\n\nA later note.`;
    expect(extractAskProposalMarker(answer).proposalId).toBeNull();
  });
});
