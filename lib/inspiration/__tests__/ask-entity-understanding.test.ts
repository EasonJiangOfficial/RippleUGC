/**
 * Per-ENTITY understanding for the Ask agent — the second half of the owner's
 * 2026-08 message: *"it should understand time, formats, hooks, scripts,
 * niches, creators, etc."*
 *
 * Time is guarded in ./ask-time.test.ts and ./ask-time-retrieval.test.ts. This
 * file pins the FIVE nouns, one describe block each, and records the verdict
 * for the two that are NOT retrievable citation kinds so a future reader knows
 * the omission is a decision rather than an oversight.
 *
 * `classifyAskEntityIntent` was already correct for FORMATS and CREATORS and is
 * deliberately not rewritten here. What was genuinely missing was hook/script
 * vocabulary: those words appear nowhere in the classifier, so a question that
 * named its subject precisely ("what hooks are working this week?") fell to the
 * ambiguous default and `describeAskScope` opened the answer with "the question
 * did not say which kind of thing to look up" — untrue, and exactly the kind of
 * wrong disclaimer the owner is complaining about.
 */
import { describe, it, expect } from "vitest";
import {
  classifyAskEntityIntent,
  allowedEntityKinds,
  describeAskScope,
  isCorpusAnswerableAsk,
} from "@/lib/inspiration/ask-intent";

// ─── FORMATS — already covered ──────────────────────────────────────────────
describe("formats: covered as a first-class citation kind", () => {
  it.each([
    "what are the trending formats this week",
    "show me the best format for studying",
    "which templates are working",
    "what structures should I try",
  ])("classifies as FORMAT: %s", (q) => {
    const intent = classifyAskEntityIntent(q);
    expect(intent.entity).toBe("format");
    expect(intent.ambiguous).toBe(false);
    expect(allowedEntityKinds(intent)).toEqual(["format"]);
  });
});

// ─── CREATORS — already covered ─────────────────────────────────────────────
describe("creators: covered as a first-class citation kind", () => {
  it.each([
    "who are the top creators this week",
    "which accounts are blowing up",
    "show me the biggest influencers in study",
    "what channels should I watch",
  ])("classifies as CREATOR: %s", (q) => {
    const intent = classifyAskEntityIntent(q);
    expect(intent.entity).toBe("creator");
    expect(intent.ambiguous).toBe(false);
    expect(allowedEntityKinds(intent)).toEqual(["creator"]);
  });
});

// ─── HOOKS — the genuine gap, now closed ────────────────────────────────────
describe("hooks: recognised as a VIDEO aspect, not a fourth entity", () => {
  it.each([
    "what hooks are working this week",
    "show me the best openers",
    "which opening lines are landing",
  ])("records aspect=hook and stops calling the question ambiguous: %s", (q) => {
    const intent = classifyAskEntityIntent(q);
    expect(intent.aspect).toBe("hook");
    // A hook is a COLUMN on a video row (TrendVideo.hook), so the retrieved
    // kind is — and always was — videos. What changed is only the disclaimer.
    expect(intent.entity).toBe("video");
    expect(intent.ambiguous).toBe(false);
    expect(allowedEntityKinds(intent)).toEqual(["video"]);
  });

  it("the scope note tells the answer to lead with the hooks themselves", () => {
    const note = describeAskScope(
      classifyAskEntityIntent("what hooks are working this week"),
    );
    expect(note).toMatch(/specifically about HOOKS/);
    // …and no longer opens with the false "you didn't say which kind" clause.
    expect(note).not.toMatch(/did not say which kind/i);
  });

  // The aspect NEVER overrides a named entity, so the owner's 2026-07-29
  // "only show what I asked for" gate is untouched for every question that
  // already resolved one. MUTATION: add "hooks" to VIDEO_INTENT_TOKENS
  // instead of the aspect set → RED (this becomes "mixed" and starts pulling
  // creator AND format cards into a hook question).
  it("does not widen a question that already named an entity", () => {
    const intent = classifyAskEntityIntent(
      "what hooks would work for a fitness creator",
    );
    expect(intent.aspect).toBe("hook");
    expect(intent.entity).toBe("creator");
    expect(allowedEntityKinds(intent)).toEqual(["creator"]);
  });

  it("a hook question about videos stays a single-kind VIDEO retrieval", () => {
    const intent = classifyAskEntityIntent("what hooks do the top videos use");
    expect(intent.entity).toBe("video");
    expect(allowedEntityKinds(intent)).toEqual(["video"]);
  });
});

// ─── SCRIPTS — the same gap, same shape ─────────────────────────────────────
describe("scripts: recognised as a VIDEO aspect", () => {
  it.each([
    "what scripts are working this week",
    "show me the transcripts of the top videos",
    "which captions perform best",
  ])("records aspect=script: %s", (q) => {
    expect(classifyAskEntityIntent(q).aspect).toBe("script");
  });

  it("hook wins when a question names both", () => {
    expect(
      classifyAskEntityIntent("write a hook for this script").aspect,
    ).toBe("hook");
  });

  it("the scope note names the script aspect", () => {
    const note = describeAskScope(
      classifyAskEntityIntent("what scripts are working"),
    );
    expect(note).toMatch(/specifically about SCRIPTS/);
  });
});

// ─── NICHES — covered as a SCOPE, deliberately not as a citation kind ───────
describe("niches: covered as a retrieval SCOPE, not a citation kind", () => {
  // The verdict, recorded: `Niche` is a filter dimension across the whole Ask
  // path — `AskRetrievalFilters.nicheId`, the campaign→niche derivation for
  // formats (`deriveCampaignNicheScope`), the creator card's niche chip and the
  // format citation's `nicheNames`. There is no "niche citation" to return, so
  // a question ABOUT niches genuinely is a question we answer through videos,
  // and the ambiguous disclaimer is honest for it rather than wrong. Adding a
  // niche citation kind is a new feature, not a fix, and is out of scope here.
  it("a niche-scoped retrieval announces the niche in the scope note", () => {
    const note = describeAskScope(classifyAskEntityIntent("top videos"), {
      nicheName: "Study",
    });
    expect(note).toMatch(/Niche filter applied: Study/);
  });

  it("a question ABOUT niches keeps the honest ambiguous default (no niche entity exists to return)", () => {
    const intent = classifyAskEntityIntent("which niches are growing");
    expect(intent.entity).toBe("video");
    expect(intent.ambiguous).toBe(true);
    expect(intent.aspect).toBeNull();
  });
});

// ─── The corpus-answerable gate is EXTENDED, never weakened ─────────────────
describe("the corpus-answerable override is extended, not weakened", () => {
  // The 2026-07-29 incident: a soft freshness cue bought a web grant on a
  // question our own tables answer, and the agent recommended viewlify.app /
  // totalviews.co for view counts already on its cards. `isCorpusAnswerableAsk`
  // is the gate that stopped it, and it returns false for an AMBIGUOUS ask.
  it("keeps saying YES to the originally-reported question", () => {
    expect(
      isCorpusAnswerableAsk("What are the most popular vids for Phrasly right now?"),
    ).toBe(true);
  });

  it("keeps saying NO to a genuinely external question", () => {
    expect(isCorpusAnswerableAsk("what changed in the TikTok algorithm recently")).toBe(
      false,
    );
  });

  // NEW: a ranked hook question is answerable from our own `hook` column, and
  // now says so instead of falling through the ambiguous escape hatch. This
  // moves in the SAME direction as the 2026-07-29 fix (fewer corpus questions
  // routed to the web), never the opposite.
  it("now says YES to a ranked HOOK question, which our own hook column answers", () => {
    expect(isCorpusAnswerableAsk("what are the best hooks right now")).toBe(true);
  });

  // …but an unranked freshness question still keeps its web grant: "latest"
  // with no ranking and no stat noun is not something our tables promise.
  it("still says NO to an unranked freshness question about hooks", () => {
    expect(isCorpusAnswerableAsk("give me the latest hooks")).toBe(false);
  });
});
