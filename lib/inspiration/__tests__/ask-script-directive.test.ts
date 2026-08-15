/**
 * "Give me the script of this link" must actually return the script.
 *
 * ═══ THE BUG THIS EXISTS FOR ═══════════════════════════════════════════════
 * The pasted-link pipeline always worked: a TikTok/Instagram link in the
 * question is detected, fetched (TikTok via RapidAPI), transcribed, and the
 * spoken words are placed in the prompt as a `transcript:` field.
 *
 * But `AskIntent.aspect` — the field classifyAskEntityIntent sets to "script"
 * for "script"/"transcript"/"voiceover" — had ZERO consumers anywhere in the
 * codebase. Nothing ever told the model what to DO with that intent. Handed a
 * transcript under a research-agent system prompt ("ground, cite, analyse"),
 * the model summarised the video, or wrote a NEW script in its style, instead
 * of returning what was said. The data was there; the instruction was not.
 *
 * These tests pin the wire, not the wording: that the directive appears when
 * (script intent AND a resolved link) and stays absent otherwise. A directive
 * that fired on every question would push verbatim-transcript behaviour onto
 * ordinary research answers, so both halves of the condition are asserted.
 */
import { describe, it, expect } from "vitest";
import {
  buildAskUserPrompt,
  ASK_VERBATIM_SCRIPT_NOTE,
  wantsVerbatimScript,
} from "@/lib/inspiration/ask";
import { classifyAskEntityIntent } from "@/lib/inspiration/ask-intent";

const VIDEO_BLOCK = [
  "[Provided video 1] platform=TIKTOK creator=@someone",
  "    url: https://www.tiktok.com/@someone/video/123",
  "    caption: a caption",
  "    transcript: stop scrolling if you want more clients this month",
  "    stats: 1,000 views, 10 likes",
].join("\n");

describe("script/transcript intent reaches the prompt", () => {
  it("asks for the transcript VERBATIM when a link is pasted and a script is requested", () => {
    const prompt = buildAskUserPrompt(
      "whats the script for https://www.tiktok.com/@someone/video/123",
      [],
      [VIDEO_BLOCK],
    );
    expect(prompt).toContain(ASK_VERBATIM_SCRIPT_NOTE);
    // The transcript itself must still be in there to return.
    expect(prompt).toContain("stop scrolling if you want more clients");
  });

  it("fires on the other words people actually use for it", () => {
    for (const phrasing of [
      "give me the transcript of https://www.tiktok.com/@a/video/1",
      "whats the voiceover on https://www.instagram.com/reel/abc/",
      "can you pull the script from https://www.instagram.com/reel/abc/",
    ]) {
      expect(
        classifyAskEntityIntent(phrasing).aspect,
        `"${phrasing}" should read as a script request`,
      ).toBe("script");
      expect(
        buildAskUserPrompt(phrasing, [], [VIDEO_BLOCK]),
        `"${phrasing}" should get the verbatim directive`,
      ).toContain(ASK_VERBATIM_SCRIPT_NOTE);
    }
  });

  it("reads the VERB 'transcribe', not just the noun", () => {
    // "transcribe this" is the plainest phrasing there is and originally
    // scored as no aspect at all, so it missed the directive entirely.
    const prompt = buildAskUserPrompt(
      "transcribe https://www.tiktok.com/@a/video/1",
      [],
      [VIDEO_BLOCK],
    );
    expect(prompt).toContain(ASK_VERBATIM_SCRIPT_NOTE);
  });

  /* ═══ THE SECOND BUG: asking for a script MADE is not asking for one READ ══
     `aspect` fires on the NOUN, so the first version of this directive could
     not tell "what's the script of this video" from "write me a script based
     on this video" — and told the second one "do not write a NEW script in
     its style", the exact opposite of the request. Creation wording must
     suppress it while still leaving the transcript in context as material. */
  it("does NOT force verbatim when the user wants a NEW script written", () => {
    for (const creative of [
      "write me a script based on https://www.tiktok.com/@a/video/1",
      "adapt this script for my niche https://www.tiktok.com/@a/video/1",
      "give me 5 script ideas like https://www.tiktok.com/@a/video/1",
      "rewrite the script from https://www.tiktok.com/@a/video/1",
      "make me a script like this https://www.tiktok.com/@a/video/1",
      "a script similar to https://www.tiktok.com/@a/video/1",
      "come up with a script inspired by https://www.tiktok.com/@a/video/1",
    ]) {
      const prompt = buildAskUserPrompt(creative, [], [VIDEO_BLOCK]);
      expect(
        prompt,
        `"${creative}" asks for a NEW script — the verbatim directive would invert it`,
      ).not.toContain(ASK_VERBATIM_SCRIPT_NOTE);
      // …but the transcript is STILL there to write from. Suppressing the
      // directive must never suppress the material.
      expect(prompt).toContain("stop scrolling if you want more clients");
    }
  });

  /* ═══ THE THIRD BUG: a creation VERB is not a creation REQUEST ════════════
     The first suppressor was a flat verb list, which then misread the most
     ordinary ways of asking for a transcript. Two separate reasons:

       · "write out / write down / type up the script" — the verb means
         DICTATE, not author.
       · "generate a transcript", "create a transcript", "make me a
         transcript" — you cannot author someone ELSE'S transcript, so the
         verb carries no creative intent when its object already exists.

     "script" is the only genuinely ambiguous noun, which is why it alone is
     left to the verb check. */
  it("treats dictation phrasings as retrieval, not authoring", () => {
    for (const q of [
      "write out the script for this",
      "write down the transcript",
      "type out the script",
      "give me the exact script word for word",
    ]) {
      expect(wantsVerbatimScript(q), `"${q}" is dictation`).toBe(true);
    }
  });

  it("a creation verb aimed at a transcript is still retrieval", () => {
    for (const q of [
      "generate a transcript of this",
      "create a transcript",
      "make me a transcript",
    ]) {
      expect(wantsVerbatimScript(q), `"${q}" asks for existing words`).toBe(true);
    }
  });

  /* ═══ THE FOURTH BUG: "retrieval-only" was too generous ═══════════════════
     voiceover / caption / dialogue were briefly treated as nouns you cannot
     author, on the theory that they are "the video's words". In a POSTING
     product they are the opposite: they are the things a creator asks the
     agent to write for them. Every one of these was forced to dump the source
     transcript instead. Only the transcript family is truly retrieval-only —
     a transcript is a record of what was already said. */
  it("still WRITES the things creators actually ask to have written", () => {
    for (const q of [
      "write me a new voiceover for this",
      "write me some captions for this video",
      "write captions for my post",
      "generate captions for this",
      "write a voiceover for this clip",
      "write the dialogue for my skit",
      "draft captions for this",
    ]) {
      expect(
        wantsVerbatimScript(q),
        `"${q}" asks the agent to AUTHOR — forcing verbatim dumps the source instead`,
      ).toBe(false);
    }
  });

  it("…while the same nouns still READ back when no creation verb is present", () => {
    for (const q of [
      "what are the captions",
      "whats the voiceover on this",
      "whats the dialogue in this",
    ]) {
      expect(wantsVerbatimScript(q), `"${q}" is a plain read`).toBe(true);
    }
  });

  it("newness still wins over both — even next to a retrieval noun", () => {
    // Names a transcript AND a creation verb, and is still a creative ask:
    // this is why the newness check runs FIRST.
    expect(wantsVerbatimScript("write a script based on the transcript")).toBe(false);
    expect(wantsVerbatimScript("draft a script for my brand")).toBe(false);
  });

  it("wantsVerbatimScript is the whole distinction, testable on its own", () => {
    expect(wantsVerbatimScript("whats the script for this")).toBe(true);
    expect(wantsVerbatimScript("write me a script")).toBe(false);
    // No script word at all — not this directive's business either way.
    expect(wantsVerbatimScript("why did this do well")).toBe(false);
  });

  /* The directive must NOT leak onto ordinary questions — it would turn every
     research answer into a transcript dump. */
  it("stays out of a normal question about a pasted link", () => {
    const prompt = buildAskUserPrompt(
      "why did https://www.tiktok.com/@someone/video/123 do so well",
      [],
      [VIDEO_BLOCK],
    );
    expect(prompt).not.toContain(ASK_VERBATIM_SCRIPT_NOTE);
  });

  it("stays out when a script is asked for but NO link resolved", () => {
    // Nothing to quote verbatim — the corpus path answers this normally, and
    // an instruction to return "the transcript above" would point at nothing.
    const prompt = buildAskUserPrompt("what script should I write", ["corpus"], []);
    expect(prompt).not.toContain(ASK_VERBATIM_SCRIPT_NOTE);
  });

  it("orders the directive AFTER the transcript it refers to", () => {
    const prompt = buildAskUserPrompt(
      "script for https://www.tiktok.com/@someone/video/123",
      [],
      [VIDEO_BLOCK],
    );
    // "the `transcript:` field ... above" is only true in this order.
    expect(prompt.indexOf(VIDEO_BLOCK)).toBeLessThan(
      prompt.indexOf(ASK_VERBATIM_SCRIPT_NOTE),
    );
  });
});
