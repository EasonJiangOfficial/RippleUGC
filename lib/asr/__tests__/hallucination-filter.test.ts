/**
 * lib/asr/hallucination-filter.ts. Owner: "sometimes it ads onto the script
 * and freestyles". Coordinator ruling (final): precision over recall — a real
 * line dropped silently is worse than an invented word kept.
 *
 * The corpus fixtures are REAL Groq responses (fixtures/groq-segments.json,
 * 2026-10-13). The "real speech" cases are the verifier's constructed
 * segments (scratchpad hf.mts): every one must be kept.
 */
import { describe, it, expect } from "vitest";
import { filterHallucinatedSegments, type AsrSegment } from "@/lib/asr/hallucination-filter";
import fixtures from "./fixtures/groq-segments.json";

type Fixture = { text: string; segments: AsrSegment[] };
const run = (f: Fixture) => filterHallucinatedSegments(f.segments, f.text);
const seg = (start: number, end: number, text: string, avg_logprob = -0.1): AsrSegment => ({
  start,
  end,
  text,
  avg_logprob,
});

describe("real speech is never dropped (verifier's hf.mts cases)", () => {
  const cases: Record<string, AsrSegment[]> = {
    pauseStretched: [seg(0, 3.2, " Wait.", -0.2), seg(3.2, 6, " Here is the thing about this product.")],
    twoWordsOver4s: [seg(0, 4.1, " Look, guys.", -0.2), seg(4.1, 7, " this changed my life completely.")],
    musicIntroFirstSeg: [seg(0, 10, " Hey guys, welcome back.", -0.3), seg(10, 13, " Today I'm testing this serum.", -0.2)],
    firstThankYou: [seg(2.5, 3.4, " Thank you so much.", -0.45), seg(3.4, 6, " for 1 million followers.", -0.3)],
    outroBye: [seg(0, 5, " And that's my morning routine, see you tomorrow.", -0.2), seg(7.5, 8, " Bye!", -0.5)],
    doubleThanks: [seg(0, 3, " I just want to say thank you.", -0.2), seg(3.1, 3.8, " Thank you.", -0.45)],
    youPunch: [seg(0, 2, " Who needs this? I'm telling you.", -0.2), seg(2.1, 2.5, " You.", -0.5)],
    sungNote: [seg(0, 4, " Ohhh", -0.5), seg(4, 8, " baby baby baby oh", -0.5)],
    chant: [seg(0, 1.5, " Let's go!", -0.5), seg(1.5, 3, " Let's go!", -0.5)],
    cjk: [seg(0, 6, "今天我们来试试这个", -0.2)],
    korean: [seg(0, 6, " 오늘은 이거 해볼게요", -0.2)],
    longWord: [seg(0, 3.1, " Supercalifragilisticexpialidocious!", -0.2)],
    numbers: [seg(0, 3.5, " $1,000,000.", -0.2)],
    slowSpeaker: [seg(0, 6.5, " So... yeah.", -0.2)],
    asmr: [seg(0, 12, " Okay. Now the toner.", -0.2)],
  };
  for (const [name, segments] of Object.entries(cases)) {
    it(`${name}: kept, Groq text returned verbatim`, () => {
      const out = filterHallucinatedSegments(segments, "GROQ TEXT");
      expect(out.dropped).toEqual([]);
      expect(out.text).toBe("GROQ TEXT");
    });
  }

  it("a stock phrase that is thin but has no second signal is kept (segment 0 is never isolated)", () => {
    const out = filterHallucinatedSegments([seg(0, 30, " Thank you.", -0.36)], "x");
    expect(out.dropped).toEqual([]);
  });

  it("'Thank you so much.' is not stock: matching is whole-segment exact", () => {
    const out = filterHallucinatedSegments(
      [seg(0, 2, " Hi."), seg(10, 40, " Thank you so much.", -0.9)],
      "x",
    );
    expect(out.dropped).toEqual([]);
  });

  it("a non-stock line repeated but not stretched thin is kept (a chorus)", () => {
    const out = filterHallucinatedSegments(
      [seg(0, 3, " I am going home.", -0.7), seg(3, 6, " I am going home.", -0.7)],
      "x",
    );
    expect(out.dropped).toEqual([]);
  });
});

describe("what is dropped", () => {
  it("punctuation-only and music-note-only segments", () => {
    const out = filterHallucinatedSegments(
      [seg(0, 4, " ♪"), seg(4, 6, " real words here now"), seg(6, 7, " ..."), seg(7, 8, " …")],
      "x",
    );
    expect(out.dropped.map((d) => d.reason)).toEqual(["empty", "empty", "empty"]);
    expect(out.text).toBe("real words here now");
  });

  it("a thin stock phrase isolated by >= 2 s", () => {
    const out = filterHallucinatedSegments(
      [seg(0, 4, " Here is the recipe."), seg(9, 40, " Thanks for watching!", -0.2)],
      "x",
    );
    expect(out.dropped.map((d) => d.reason)).toEqual(["stock"]);
  });

  it("the caption-credit family by prefix", () => {
    const out = filterHallucinatedSegments(
      [seg(0, 4, " Real words here."), seg(30, 60, " Subtitles by the Amara.org community", -0.7)],
      "x",
    );
    expect(out.dropped.map((d) => d.reason)).toEqual(["stock"]);
  });

  it("a thin exact loop of the previous kept line at low confidence", () => {
    const out = filterHallucinatedSegments(
      [seg(0, 3, " I am going home."), seg(3, 30, " I am going home.", -0.7)],
      "x",
    );
    expect(out.dropped.map((d) => d.reason)).toEqual(["loop"]);
  });
});

describe("real Groq outputs (fixtures)", () => {
  it("125 s tone, ogg: every invented 'Thank you' and the '.' dropped (no_speech_prob 0.000 on all)", () => {
    const f = fixtures.tone125s_ogg as Fixture;
    expect(f.segments.every((s) => s.no_speech_prob === 0)).toBe(true);
    const out = run(f);
    expect(out.text).toBe("");
    expect(out.dropped.map((d) => d.reason)).toEqual(["stock", "stock", "stock", "empty"]);
  });

  it("200 s tone, mp3: six repeats dropped; the FIRST 'Thank you.' (avg_logprob -0.36, segment 0) has no second signal and is kept", () => {
    const out = run(fixtures.tone200s_mp3 as Fixture);
    expect(out.dropped).toHaveLength(6);
    expect(out.text).toBe("Thank you.");
  });

  it("drops the 'Thank you.' invented over the 10.9 s music tail of a 7.9-minute talk", () => {
    const out = run(fixtures.long7min_mp3_tail as Fixture);
    expect(out.dropped).toEqual([expect.objectContaining({ text: " Thank you.", reason: "stock" })]);
    expect(out.text.endsWith("it gives me my whole week back.")).toBe(true);
  });

  it("59 s clip: the short invented tail ' you' is KEPT under the ruling (0.5 s, not stretched thin); Groq text verbatim", () => {
    const f = fixtures.speechMusicTail_ogg as Fixture;
    const out = run(f);
    expect(out.dropped).toEqual([]);
    expect(out.text).toBe(f.text);
  });

  it("the real spoken 'Thank you.' is kept, ogg and mp3", () => {
    for (const f of [fixtures.speechThankYouMusicTail_ogg, fixtures.speechThankYouMusicTail_mp3] as Fixture[]) {
      const out = run(f);
      expect(out.dropped).toEqual([]);
      expect(out.text).toContain("it costs nothing. Thank you.");
    }
  });

  it("keeps a real one-word segment ('back', 2.4 s)", () => {
    const out = run(fixtures.long15min_ogg_tail as Fixture);
    expect(out.dropped).toEqual([]);
  });
});

describe("output text", () => {
  it("nothing dropped: Groq's text verbatim, untouched", () => {
    const out = filterHallucinatedSegments([seg(0, 2, " Hi there.")], " Hi there.  ");
    expect(out.text).toBe(" Hi there.  ");
  });

  it("something dropped: kept segment texts joined with '' and trimmed, so CJK gets no inserted spaces", () => {
    const out = filterHallucinatedSegments(
      [seg(0, 3, "今天我们"), seg(3, 6, "来试试这个"), seg(6, 7, "。")],
      "今天我们来试试这个。",
    );
    expect(out.dropped.map((d) => d.reason)).toEqual(["empty"]);
    expect(out.text).toBe("今天我们来试试这个");
  });

  it("returns the given text untouched when Groq sent no segments", () => {
    expect(filterHallucinatedSegments(undefined, " raw text ")).toEqual({
      text: " raw text ",
      dropped: [],
      segmentCount: 0,
    });
  });
});
