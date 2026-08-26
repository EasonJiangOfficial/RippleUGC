/**
 * The PHRASING MATRIX for `parseAskTimeWindow`.
 *
 * Why a matrix and not more one-off cases: a missed time phrase is not an
 * error. `parseAskTimeWindow` returns `ASK_TIME_WINDOW_NONE`, the retrieval
 * layer reads that as "do not narrow anything", and the creator gets a
 * confident answer drawn from the ENTIRE corpus for a question that named a
 * window. Nothing anywhere says the window was dropped. So the coverage of
 * this parser is itself a correctness property, and this file pins it as one
 * table rather than leaving it to whichever phrasings happened to get a test.
 *
 * Every row is a phrasing a creator would actually type. Adding a row that
 * fails is the correct way to report a gap.
 */
import { describe, it, expect } from "vitest";
import {
  parseAskTimeWindow,
  type AskTimeWindowKind,
} from "@/lib/inspiration/ask-time";

/**
 * A fixed Thursday, so "this week" (Monday-based — see ask-time.ts's header)
 * is Mon 2026-08-17 .. Mon 2026-08-24 and every row below is arithmetic
 * anyone can check by hand.
 */
const NOW = new Date("2026-08-20T18:00:00.000Z");
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

interface Row {
  readonly question: string;
  readonly kind: AskTimeWindowKind;
  readonly label: string;
  readonly start: Date;
  readonly end: Date;
}

const MATRIX: readonly Row[] = [
  {
    question: "what's trending today",
    kind: "today",
    label: "today",
    start: day("2026-08-20"),
    end: day("2026-08-21"),
  },
  {
    question: "what was blowing up yesterday",
    kind: "yesterday",
    label: "yesterday",
    start: day("2026-08-19"),
    end: day("2026-08-20"),
  },
  {
    question: "what are the trending formats this week",
    kind: "this-week",
    label: "this week",
    start: day("2026-08-17"),
    end: day("2026-08-24"),
  },
  {
    question: "top videos last week",
    kind: "last-week",
    label: "last week",
    start: day("2026-08-10"),
    end: day("2026-08-17"),
  },
  {
    question: "what's popular this month",
    kind: "this-month",
    label: "this month",
    start: day("2026-08-01"),
    end: day("2026-09-01"),
  },
  {
    question: "best hooks last month",
    kind: "last-month",
    label: "last month",
    start: day("2026-07-01"),
    end: day("2026-08-01"),
  },
  {
    question: "what went viral this year",
    kind: "this-year",
    label: "this year",
    start: day("2026-01-01"),
    end: day("2027-01-01"),
  },
  {
    question: "top videos in the last 7 days",
    kind: "last-n-days",
    label: "the last 7 days",
    start: day("2026-08-14"),
    end: day("2026-08-21"),
  },
  {
    question: "what's trending recently",
    kind: "vague",
    label: "recently",
    start: day("2026-07-22"),
    end: day("2026-08-21"),
  },
  // ─── The three the 2026-08-23 audit measured as MISSES ──────────────────
  {
    // A spelled-out count. `\d{1,4}` never matched it, so this widened to the
    // whole corpus.
    question: "what's been working over the last two weeks",
    kind: "last-n-days",
    label: "the last 2 weeks",
    start: day("2026-08-07"),
    end: day("2026-08-21"),
  },
  {
    // An OPEN-ENDED window anchored on a month name — no rule existed at all.
    question: "what has been trending since july",
    kind: "since",
    label: "since July",
    start: day("2026-07-01"),
    end: day("2026-08-21"),
  },
  {
    // Same shape, "from", and the month is the CURRENT one.
    question: "show me the top videos from august",
    kind: "since",
    label: "since August",
    start: day("2026-08-01"),
    end: day("2026-08-21"),
  },
];

describe("parseAskTimeWindow — the phrasing matrix", () => {
  it.each(MATRIX)("parses $question", ({ question, kind, label, start, end }) => {
    const resolved = parseAskTimeWindow(question, { now: NOW });
    expect(resolved.stated).toBe(true);
    expect(resolved.window).toMatchObject({
      kind,
      label,
      start,
      end,
      tzOffsetMinutes: 0,
    });
  });

  /**
   * The mirrored guarantee: a question that names no time must still narrow
   * NOTHING. Widening a stated window is this file's subject; narrowing an
   * unstated one would be the same defect pointed the other way.
   */
  it.each([
    "what are the best hooks for skincare",
    "who are the top creators in fitness",
    "make me a script about cold plunges",
  ])("states no window for %s", (question) => {
    expect(parseAskTimeWindow(question, { now: NOW }).stated).toBe(false);
  });

  /**
   * A month name that has not happened yet this year walks back a year rather
   * than resolving to a window that starts in the future and ends in the past.
   */
  it("anchors a not-yet-reached month on last year", () => {
    const resolved = parseAskTimeWindow("what blew up since december", {
      now: NOW,
    });
    expect(resolved.window).toMatchObject({
      kind: "since",
      label: "since December",
      start: day("2025-12-01"),
      end: day("2026-08-21"),
    });
  });

  /**
   * The relative rule must not eat a time unit as a COUNT: "the last 2 weeks"
   * is a span, and the spelled-out forms resolve to the same span as digits.
   */
  it.each([
    ["over the past three months", "the last 3 months", day("2026-05-23")],
    ["in the last couple of days", "the last 2 days", day("2026-08-19")],
    ["over the last few weeks", "the last 3 weeks", day("2026-07-31")],
  ])("resolves %s", (question, label, start) => {
    expect(parseAskTimeWindow(question, { now: NOW }).window).toMatchObject({
      kind: "last-n-days",
      label,
      start,
      end: day("2026-08-21"),
    });
  });
});
