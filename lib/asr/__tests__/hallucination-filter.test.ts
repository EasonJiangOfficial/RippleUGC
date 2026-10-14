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

  it("a stock phrase thin but under 10 s with no second signal is kept (segment 0 is never isolated)", () => {
    const out = filterHallucinatedSegments([seg(0, 9, " Thank you.", -0.36), seg(9, 12, " Real words here.")], "x");
    expect(out.dropped).toEqual([]);
  });

  it("rule (b) needs BOTH a >= 10 s gap and low confidence: a confident 'Thank you.' after 12 s of music is kept", () => {
    const out = filterHallucinatedSegments(
      [seg(0, 4, " That's the recipe."), seg(16, 16.8, " Thank you.", -0.2)],
      "x",
    );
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

  it("rule (a): a stock phrase that is thin AND isolated >= 2 s AND low-confidence", () => {
    const out = filterHallucinatedSegments(
      [seg(0, 4, " Here is the recipe."), seg(7, 14, " Thanks for watching!", -0.5)],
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

  it("non-stock text is never dropped, even repeated, thin and low-confidence", () => {
    const out = filterHallucinatedSegments(
      [seg(0, 3, " I am going home."), seg(3, 30, " I am going home.", -0.7)],
      "x",
    );
    expect(out.dropped).toEqual([]);
  });
});

/**
 * Second verifier (scratchpad f.ts / g.ts, 2026-10-13). Real lines that an
 * earlier rule set dropped; each must be kept now.
 */
describe("real lines kept (second verifier)", () => {
  const cases: Record<string, AsrSegment[]> = {
    "F2: quiet sign-off with NO gap (4.2 s, -0.45)": [
      seg(0, 5, " Go grab yours today.", -0.2),
      seg(5, 9.2, " Thank you.", -0.45),
    ],
    "F3: a confident 'You.' answer after a 2 s pause": [
      seg(0, 3, " Who is the best creator?", -0.2),
      seg(5, 8, " You.", -0.3),
    ],
    "F5: two people both say 'Thank you.'": [
      seg(0, 3, " Here, this is for you.", -0.2),
      seg(3, 5, " Thank you.", -0.2),
      seg(5, 9.1, " Thank you.", -0.2),
    ],
    "F5: 'Yes.' said twice at low confidence": [
      seg(0, 2, " Did you like the gift?", -0.2),
      seg(4.5, 8, " Thank you very much.", -0.5),
      seg(8, 11, " Yes.", -0.5),
      seg(11, 14.5, " Yes.", -0.5),
    ],
    "F5: a chant 'Go!' 'Go!'": [seg(0, 3.5, " Go!", -0.3), seg(3.5, 7, " Go!", -0.3)],
    "a slow chorus repeated three times": [
      seg(0, 4, " Baby I love you so", -0.3),
      seg(4, 13, " Baby I love you so", -0.3),
      seg(13, 22, " Baby I love you so", -0.3),
    ],
    "'Thank you.' 3.5 s, 3 s after the last line, confident": [
      seg(0, 4, " Link is in my bio.", -0.2),
      seg(7, 10.5, " Thank you.", -0.3),
    ],
    "'Thanks for watching.' 4 s, 2.5 s gap, confident": [
      seg(0, 4, " That's my routine.", -0.2),
      seg(6.5, 10.5, " Thanks for watching.", -0.2),
    ],
  };
  for (const [name, segments] of Object.entries(cases)) {
    it(`${name}: kept`, () => {
      expect(filterHallucinatedSegments(segments, "GROQ").dropped).toEqual([]);
    });
  }

  it("a 'Thank you.' after a music-intro marker is kept; only the '♪' goes", () => {
    const out = filterHallucinatedSegments(
      [seg(0, 10, " ♪", -0.6), seg(10, 13.5, " Thank you.", -0.45), seg(13.5, 17, " for having me on the show.", -0.2)],
      "x",
    );
    expect(out.dropped.map((d) => d.text)).toEqual([" ♪"]);
    expect(out.text).toBe("Thank you. for having me on the show.");
  });
});

describe("accepted trade-offs (coordinator ruling: these shapes are the owner's freestyle)", () => {
  it("accepted: a quiet isolated sign-off after >= 10 s of non-speech is treated as invented (F1: 12 s gap, -0.5)", () => {
    const out = filterHallucinatedSegments(
      [
        seg(0, 4, " This serum changed my skin.", -0.2),
        seg(4, 8, " Link is in my bio.", -0.2),
        seg(20, 21.2, " Thank you.", -0.5),
      ],
      "x",
    );
    expect(out.dropped.map((d) => d.text)).toEqual([" Thank you."]);
  });

  it("accepted: the same rule drops a quiet 'You.' after an 11 s pause (-0.6)", () => {
    const out = filterHallucinatedSegments(
      [seg(0, 3, " Guess who I am talking to?", -0.2), seg(14, 14.5, " You.", -0.6)],
      "x",
    );
    expect(out.dropped.map((d) => d.text)).toEqual([" You."]);
  });

  it("accepted: a stock phrase stamped over >= 10 s of intro music as segment 0 is treated as invented (F4)", () => {
    const out = filterHallucinatedSegments(
      [seg(0, 12, " Thank you.", -0.3), seg(12, 16, " So today I am trying this.", -0.2)],
      "x",
    );
    expect(out.dropped.map((d) => d.text)).toEqual([" Thank you."]);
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

  it("200 s tone, mp3: all seven dropped; segment 0 (avg_logprob -0.36, 2 words over 30 s) by rule (c)", () => {
    const out = run(fixtures.tone200s_mp3 as Fixture);
    expect(out.dropped).toHaveLength(7);
    expect(out.text).toBe("");
  });

  it("rule (c): a stock phrase over >= 10 s at < 0.2 words/s, even as segment 0 with good confidence", () => {
    const out = filterHallucinatedSegments([seg(0, 30, " Thank you.", -0.2), seg(30, 33, " Real words.")], "x");
    expect(out.dropped.map((d) => d.reason)).toEqual(["stock"]);
  });

  it("drops the 'Thank you.' invented over the 10.9 s music tail of a 7.9-minute talk", () => {
    const out = run(fixtures.long7min_mp3_tail as Fixture);
    expect(out.dropped).toEqual([expect.objectContaining({ text: " Thank you.", reason: "stock" })]);
    expect(out.text.endsWith("it gives me my whole week back.")).toBe(true);
  });

  it("59 s clip: drops the ' you' invented over the music tail (15.8 s gap, avg_logprob -0.81: rule b)", () => {
    const f = fixtures.speechMusicTail_ogg as Fixture;
    expect(f.text.trim().endsWith("costs nothing. you")).toBe(true);
    const out = run(f);
    expect(out.dropped).toEqual([expect.objectContaining({ text: " you", reason: "stock" })]);
    expect(out.text.endsWith("and it costs nothing.")).toBe(true);
  });

  it("keeps the REAL spoken 'Thank you.' and drops only the invented second one, ogg and mp3", () => {
    for (const f of [fixtures.speechThankYouMusicTail_ogg, fixtures.speechThankYouMusicTail_mp3] as Fixture[]) {
      expect(f.text.trim().endsWith("Thank you. Thank you.")).toBe(true);
      const out = run(f);
      expect(out.dropped).toHaveLength(1);
      expect(out.dropped[0].start).toBeGreaterThan(58);
      expect(out.text.endsWith("it costs nothing. Thank you.")).toBe(true);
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
