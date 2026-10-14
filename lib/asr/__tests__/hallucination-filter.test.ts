/**
 * lib/asr/hallucination-filter.ts — every fixture is a REAL Groq response
 * (fixtures/groq-segments.json, recorded 2026-10-13). The owner's report:
 * "sometimes it ads onto the script and freestyles, it should not be doing
 * that". These pin what was invented, and that the real words survive.
 */
import { describe, it, expect } from "vitest";
import { filterHallucinatedSegments, type AsrSegment } from "@/lib/asr/hallucination-filter";
import fixtures from "./fixtures/groq-segments.json";

type Fixture = { text: string; segments: AsrSegment[] };
const run = (f: Fixture) => filterHallucinatedSegments(f.segments, f.text);

describe("filterHallucinatedSegments — real Groq outputs", () => {
  it("drops the ' you' Whisper invented over a 15 s music tail, keeps every spoken line", () => {
    const f = fixtures.speechMusicTail_ogg as Fixture;
    // Before: the raw text ends with the invented word.
    expect(f.text.trim().endsWith("costs nothing. you")).toBe(true);

    const out = run(f);
    expect(out.dropped).toEqual([
      expect.objectContaining({ text: " you", reason: "stock" }),
    ]);
    expect(out.text.endsWith("and it costs nothing.")).toBe(true);
    expect(out.text.startsWith("I tried every morning routine")).toBe(true);
    expect(out.segmentCount).toBe(13);
  });

  it("keeps a REAL spoken 'Thank you.' at the end and drops only the invented second one (ogg)", () => {
    const f = fixtures.speechThankYouMusicTail_ogg as Fixture;
    expect(f.text.trim().endsWith("Thank you. Thank you.")).toBe(true);

    const out = run(f);
    expect(out.dropped).toHaveLength(1);
    expect(out.dropped[0]).toMatchObject({ reason: "stock", text: " Thank you." });
    expect(out.dropped[0].start).toBeGreaterThan(58); // the one in the music tail
    expect(out.text.endsWith("it costs nothing. Thank you.")).toBe(true);
  });

  it("same audio as mp3: the real 'Thank you.' is inside a long segment and survives; the tail copy is dropped", () => {
    const out = run(fixtures.speechThankYouMusicTail_mp3 as Fixture);
    expect(out.dropped.map((d) => d.reason)).toEqual(["stock"]);
    expect(out.text.endsWith("it costs nothing. Thank you.")).toBe(true);
  });

  it("drops everything Whisper invented over a 125 s tone (no_speech_prob was 0.000 on all of it)", () => {
    const f = fixtures.tone125s_ogg as Fixture;
    expect(f.segments.every((s) => s.no_speech_prob === 0)).toBe(true);
    const out = run(f);
    expect(out.text).toBe("");
    expect(out.dropped.map((d) => d.reason)).toEqual(["rate", "rate", "rate", "empty"]);
  });

  it("drops seven 'Thank you.' segments over a 200 s tone", () => {
    const out = run(fixtures.tone200s_mp3 as Fixture);
    expect(out.text).toBe("");
    expect(out.dropped).toHaveLength(7);
  });

  it("drops the trailing 'Thank you.' invented over the music tail of a 7.9-minute talk", () => {
    const out = run(fixtures.long7min_mp3_tail as Fixture);
    expect(out.dropped).toEqual([expect.objectContaining({ text: " Thank you.", reason: "rate" })]);
    expect(out.text.endsWith("it gives me my whole week back.")).toBe(true);
  });

  it("keeps a real one-word segment ('back', 2.4 s) — the rate rule only judges segments of 3 s or more", () => {
    const f = fixtures.long15min_ogg_tail as Fixture;
    const back = f.segments.at(-1)!;
    expect(back.text).toBe(" back");
    expect(back.end - back.start).toBeLessThan(3);
    const out = run(f);
    expect(out.dropped).toEqual([]);
    expect(out.text.endsWith("my whole week back")).toBe(true);
  });
});

describe("filterHallucinatedSegments — rules in isolation", () => {
  const seg = (start: number, end: number, text: string, avg_logprob = -0.1): AsrSegment => ({
    start,
    end,
    text,
    avg_logprob,
  });

  it("a stock phrase needs TWO signals: isolated alone keeps a real 'thank you' said after a pause", () => {
    const out = filterHallucinatedSegments(
      [seg(0, 4, " Here is the recipe."), seg(9, 9.8, " Thank you.", -0.1)],
      "",
    );
    expect(out.dropped).toEqual([]);
    expect(out.text).toBe("Here is the recipe. Thank you.");
  });

  it("isolated + low confidence drops a stock phrase", () => {
    const out = filterHallucinatedSegments(
      [seg(0, 4, " Here is the recipe."), seg(20, 20.6, " Thanks for watching!", -0.6)],
      "",
    );
    expect(out.dropped.map((d) => d.reason)).toEqual(["stock"]);
    expect(out.text).toBe("Here is the recipe.");
  });

  it("'Subtitles by …' is stock by prefix", () => {
    const out = filterHallucinatedSegments(
      [seg(0, 4, " Real words here."), seg(30, 32, " Subtitles by the Amara.org community", -0.7)],
      "",
    );
    expect(out.dropped.map((d) => d.reason)).toEqual(["stock"]);
  });

  it("a non-stock line repeated at low confidence is a loop; repeated at normal confidence it is kept (a chorus)", () => {
    const loop = filterHallucinatedSegments(
      [seg(0, 3, " I am going home.", -0.2), seg(3, 6, " I am going home.", -0.7)],
      "",
    );
    expect(loop.dropped.map((d) => d.reason)).toEqual(["loop"]);
    const chorus = filterHallucinatedSegments(
      [seg(0, 3, " I am going home.", -0.2), seg(3, 6, " I am going home.", -0.2)],
      "",
    );
    expect(chorus.dropped).toEqual([]);
  });

  it("does not treat a normal line containing 'you' or 'thank you' as stock", () => {
    const out = filterHallucinatedSegments(
      [seg(0, 2, " Hi."), seg(30, 32, " Thank you for the gift, mom.", -0.9)],
      "",
    );
    expect(out.dropped).toEqual([]);
  });

  it("counts characters, not spaces, for Chinese/Japanese: a real 6 s line is not 'too slow'", () => {
    const out = filterHallucinatedSegments(
      [
        seg(0, 6, "今天我想告诉你们我是怎么在一个下午计划一整周的内容的"),
        seg(6, 12, "毎朝の習慣を全部試してみたので、あなたは試さなくていいです。"),
      ],
      "",
    );
    expect(out.dropped).toEqual([]);
  });

  it("drops a music-note-only segment (no words)", () => {
    const out = filterHallucinatedSegments([seg(0, 4, " Hello there."), seg(4, 9, " ♪♪")], "");
    expect(out.dropped.map((d) => d.reason)).toEqual(["empty"]);
  });

  it("returns the fallback text untouched when Groq sent no segments", () => {
    expect(filterHallucinatedSegments(undefined, " raw text ")).toEqual({
      text: " raw text ",
      dropped: [],
      segmentCount: 0,
    });
    expect(filterHallucinatedSegments([], "x").text).toBe("x");
  });
});
