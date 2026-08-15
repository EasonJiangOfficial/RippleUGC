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
