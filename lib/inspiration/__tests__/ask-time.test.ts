/**
 * `lib/inspiration/ask-time.ts` — the Ask agent's TIME-WINDOW parser.
 *
 * ─── The reported failure ───────────────────────────────────────────────────
 * Owner, 2026-08: *"for the research inspiration agent, if I ask for formats
 * this week it should understand that I mean only formats this current week, it
 * shouldnt be referencing things weeks ago or months ago."* The evidence was
 * the question **"What are the trending formats this week?"** answered with
 * citation cards reading **"trending 2mo ago"**, twice.
 *
 * The phrase was ALREADY matched — by `SOFT_FRESHNESS_PATTERNS` in ./ask.ts —
 * but only to pick a model tier and a web grant. Nothing turned it into a date
 * predicate. This file guards the missing half: the phrase → a real, bounded,
 * locally-resolved `[start, end)`.
 *
 * Every test injects `now` explicitly. A time test that reads the wall clock
 * passes on Tuesday and fails on Sunday, which is not a guard.
 */
import { describe, it, expect } from "vitest";
import {
  parseAskTimeWindow,
  isWithinAskTimeWindow,
  describeAskTimeWindow,
  VAGUE_RECENCY_DAYS,
  ASK_TIME_WINDOW_NONE,
  type AskTimeWindow,
} from "@/lib/inspiration/ask-time";

/** Wednesday 2026-08-05, 15:00 UTC. Mid-week on purpose: a Monday or a Sunday
 *  would hide a week-boundary off-by-one behind a zero-length shift. */
const WED = new Date("2026-08-05T15:00:00.000Z");

/** Resolve and assert a window came back at all. */
function windowFor(
  question: string,
  opts: { now?: Date; tzOffsetMinutes?: number } = {},
): AskTimeWindow {
  const res = parseAskTimeWindow(question, { now: WED, ...opts });
  expect(res.stated).toBe(true);
  return res.window!;
}

const iso = (d: Date) => d.toISOString();

// ─── The load-bearing negative: no cue must mean NO narrowing ───────────────
describe("a question with NO time cue states no window at all", () => {
  it.each([
    "What hooks work best for a study niche?",
    "Show me the most popular vids for Phrasly",
    "How can I adapt this format for Higgsfield?",
    "Which video got 2000 views in this niche?",
    "who are the top creators",
    "what are the trending formats",
  ])("states no window: %s", (question) => {
    expect(parseAskTimeWindow(question, { now: WED })).toEqual(
      ASK_TIME_WINDOW_NONE,
    );
  });

  it("returns the discriminated `stated: false` marker, not a null window object", () => {
    const res = parseAskTimeWindow("what formats are popular", { now: WED });
    expect(res.stated).toBe(false);
    expect(res.window).toBeNull();
  });

  // Narrowing an UNTIMED question would be the reported bug mirrored: the
  // agent would start hiding material the user never excluded. This is the
  // single most important assertion in the file.
  it("never invents a window from ordinary product vocabulary", () => {
    for (const q of [
      "best performing hooks",
      "top formats for gambling",
      "show me viral videos",
      "list creators with 2000 followers",
    ]) {
      expect(parseAskTimeWindow(q, { now: WED }).stated).toBe(false);
    }
  });
});

// ─── "this week" — the reported phrase ──────────────────────────────────────
describe('"this week" resolves to a BOUNDED, Monday-anchored local week', () => {
  it("opens on Monday 00:00 local and closes on the next Monday 00:00 local", () => {
    const w = windowFor("What are the trending formats this week?");
    expect(w.kind).toBe("this-week");
    expect(w.label).toBe("this week");
    // 2026-08-05 is a Wednesday → Monday is 2026-08-03.
    expect(iso(w.start)).toBe("2026-08-03T00:00:00.000Z");
    expect(iso(w.end)).toBe("2026-08-10T00:00:00.000Z");
    expect(w.vague).toBe(false);
  });

  it("is exactly seven days long — a bound, not an open-ended 'since'", () => {
    const w = windowFor("what formats are trending this week");
    expect(w.end.getTime() - w.start.getTime()).toBe(7 * 86_400_000);
  });

  // The whole point of the fix: a two-month-old format is NOT in this week.
  it("EXCLUDES the two-month-old item from the report", () => {
    const w = windowFor("What are the trending formats this week?");
    expect(isWithinAskTimeWindow(new Date("2026-06-04T00:00:00Z"), w)).toBe(
      false,
    );
    expect(isWithinAskTimeWindow(new Date("2026-08-04T09:00:00Z"), w)).toBe(
      true,
    );
  });

  it("is half-open — the closing instant belongs to NEXT week, not this one", () => {
    const w = windowFor("trending formats this week");
    expect(isWithinAskTimeWindow(w.start, w)).toBe(true);
    expect(isWithinAskTimeWindow(w.end, w)).toBe(false);
    expect(isWithinAskTimeWindow(new Date(w.end.getTime() - 1), w)).toBe(true);
  });

  it("treats a Monday as the FIRST day of this week, not the last of last week", () => {
    const monday = new Date("2026-08-03T09:00:00.000Z");
    const w = windowFor("formats this week", { now: monday });
    expect(iso(w.start)).toBe("2026-08-03T00:00:00.000Z");
    expect(iso(w.end)).toBe("2026-08-10T00:00:00.000Z");
  });

  // Monday-vs-Sunday is a real, decidable difference and the repo holds both
  // conventions (lib/calendar-grid.ts pins Sunday for a PICKER grid;
  // lib/community/weekly-goals.ts walks back to Monday for a REPORTING week).
  // "What is trending this week" is a reporting question. This pins the choice
  // so it cannot drift silently.
  it("anchors a SUNDAY to the week that is ending, per the Monday convention", () => {
    const sunday = new Date("2026-08-09T20:00:00.000Z");
    const w = windowFor("formats this week", { now: sunday });
    expect(iso(w.start)).toBe("2026-08-03T00:00:00.000Z");
    expect(iso(w.end)).toBe("2026-08-10T00:00:00.000Z");
    // A Sunday-anchored week would have opened on 2026-08-09 instead.
    expect(iso(w.start)).not.toBe("2026-08-09T00:00:00.000Z");
  });
});

// ─── TIMEZONE — the user's week, not the server's ───────────────────────────
describe("the week is resolved against the USER'S local calendar", () => {
  // The exact precedent: app/api/posts/ensure-daily takes `today` +
  // `tzOffsetMinutes` because `scheduledAt` is a UTC instant displayed
  // locally. Same convention here: local = UTC − offset, so UTC = local +
  // offset (EST → 300).
  it("shifts the boundaries by the offset (UTC-7 → local midnight is 07:00Z)", () => {
    const w = windowFor("trending formats this week", { tzOffsetMinutes: 420 });
    expect(iso(w.start)).toBe("2026-08-03T07:00:00.000Z");
    expect(iso(w.end)).toBe("2026-08-10T07:00:00.000Z");
    expect(w.tzOffsetMinutes).toBe(420);
  });

  it("shifts the other way for a UTC+ offset (UTC+2 → local midnight is 22:00Z the day before)", () => {
    const w = windowFor("trending formats this week", { tzOffsetMinutes: -120 });
    expect(iso(w.start)).toBe("2026-08-02T22:00:00.000Z");
    expect(iso(w.end)).toBe("2026-08-09T22:00:00.000Z");
  });

  // The case UTC-only resolution gets WRONG: Sunday 23:00 in UTC−7 is
  // Monday 06:00 UTC. The user is still in the old week; the server is not.
  it("keeps a Sunday-evening asker in the week they are actually living in", () => {
    const sundayEveningLocal = new Date("2026-08-10T06:00:00.000Z"); // Sun 23:00 PDT
    const local = windowFor("formats this week", {
      now: sundayEveningLocal,
      tzOffsetMinutes: 420,
    });
    expect(iso(local.start)).toBe("2026-08-03T07:00:00.000Z");

    // Resolved as UTC instead, the same instant lands in the NEXT week — the
    // silent server-time bug this parameter exists to prevent.
    const asUtc = windowFor("formats this week", { now: sundayEveningLocal });
    expect(iso(asUtc.start)).toBe("2026-08-10T00:00:00.000Z");
    expect(local.start.getTime()).toBeLessThan(asUtc.start.getTime());
  });

  it("falls back to UTC when no offset is supplied, and RECORDS that it did", () => {
    const w = windowFor("formats this week");
    expect(w.tzOffsetMinutes).toBe(0);
    expect(iso(w.start)).toBe("2026-08-03T00:00:00.000Z");
  });

  it("degrades a malformed/out-of-range offset to UTC rather than producing NaN bounds", () => {
    for (const bad of [NaN, Infinity, 99_999, -99_999]) {
      const w = windowFor("formats this week", { tzOffsetMinutes: bad });
      expect(Number.isFinite(w.start.getTime())).toBe(true);
      expect(Number.isFinite(w.end.getTime())).toBe(true);
      // Clamped to the real-world bound, never NaN.
      expect(Math.abs(w.tzOffsetMinutes)).toBeLessThanOrEqual(840);
    }
  });
});

// ─── The rest of the vocabulary the owner listed ────────────────────────────
describe("the other time expressions", () => {
  it("resolves 'today' to the local calendar day", () => {
    const w = windowFor("what formats are trending today");
    expect(w.kind).toBe("today");
    expect(iso(w.start)).toBe("2026-08-05T00:00:00.000Z");
    expect(iso(w.end)).toBe("2026-08-06T00:00:00.000Z");
  });

  it("resolves 'yesterday' to the day before, not to a rolling 24h", () => {
    const w = windowFor("what went viral yesterday");
    expect(w.kind).toBe("yesterday");
    expect(iso(w.start)).toBe("2026-08-04T00:00:00.000Z");
    expect(iso(w.end)).toBe("2026-08-05T00:00:00.000Z");
  });

  it("resolves 'last week' to the PREVIOUS calendar week", () => {
    const w = windowFor("what was trending last week");
    expect(w.kind).toBe("last-week");
    expect(iso(w.start)).toBe("2026-07-27T00:00:00.000Z");
    expect(iso(w.end)).toBe("2026-08-03T00:00:00.000Z");
  });

  it("resolves 'this month' to the calendar month", () => {
    const w = windowFor("best formats this month");
    expect(w.kind).toBe("this-month");
    expect(iso(w.start)).toBe("2026-08-01T00:00:00.000Z");
    expect(iso(w.end)).toBe("2026-09-01T00:00:00.000Z");
  });

  it("resolves 'last month' to the previous calendar month, crossing the year end correctly", () => {
    const w = windowFor("what worked last month", {
      now: new Date("2026-01-14T12:00:00Z"),
    });
    expect(iso(w.start)).toBe("2025-12-01T00:00:00.000Z");
    expect(iso(w.end)).toBe("2026-01-01T00:00:00.000Z");
  });

  it("resolves 'this year' to the calendar year", () => {
    const w = windowFor("what formats have trended this year");
    expect(w.kind).toBe("this-year");
    expect(iso(w.start)).toBe("2026-01-01T00:00:00.000Z");
    expect(iso(w.end)).toBe("2027-01-01T00:00:00.000Z");
  });

  it.each([
    ["in the last 7 days", 7],
    ["over the past 3 days", 3],
    ["the last 30 days", 30],
    ["last 2 weeks", 14],
    ["past 2 months", 60],
  ])("resolves '%s' to a %i-day trailing window ending today", (phrase, days) => {
    const w = windowFor(`what formats are trending ${phrase}`);
    expect(w.end.getTime() - w.start.getTime()).toBe(days * 86_400_000);
    // Ends at the END of today (tomorrow 00:00), so today's own rows count.
    expect(iso(w.end)).toBe("2026-08-06T00:00:00.000Z");
  });
});

// ─── VAGUE cues ─────────────────────────────────────────────────────────────
describe("soft cues resolve to a generous window and are FLAGGED vague", () => {
  it.each(["recently", "right now", "the latest", "currently", "lately"])(
    "flags '%s' as vague",
    (cue) => {
      const w = windowFor(`what formats are working ${cue}`);
      expect(w.kind).toBe("vague");
      expect(w.vague).toBe(true);
      expect(w.end.getTime() - w.start.getTime()).toBe(
        VAGUE_RECENCY_DAYS * 86_400_000,
      );
    },
  );

  // Over-narrowing a soft cue is the same defect as the reported one, mirrored:
  // it would hide material the user never excluded. 30 days matches the public
  // Inspiration page's own "Month" chip.
  it("is generous — a soft cue never collapses to a single day", () => {
    const w = windowFor("what's popular right now");
    expect(VAGUE_RECENCY_DAYS).toBeGreaterThanOrEqual(14);
    expect(isWithinAskTimeWindow(new Date("2026-07-20T00:00:00Z"), w)).toBe(
      true,
    );
  });

  it("an EXPLICIT span beats a soft cue in the same sentence", () => {
    const w = windowFor("what are the latest formats this week");
    expect(w.kind).toBe("this-week");
    expect(w.vague).toBe(false);
  });
});

// ─── isWithinAskTimeWindow / describeAskTimeWindow ──────────────────────────
describe("window helpers", () => {
  it("treats a missing/unparseable date as OUT of window — an undated item cannot evidence a dated claim", () => {
    const w = windowFor("formats this week");
    expect(isWithinAskTimeWindow(null, w)).toBe(false);
    expect(isWithinAskTimeWindow(undefined, w)).toBe(false);
    expect(isWithinAskTimeWindow("not-a-date", w)).toBe(false);
  });

  it("accepts an ISO string as well as a Date (citations carry ISO strings)", () => {
    const w = windowFor("formats this week");
    expect(isWithinAskTimeWindow("2026-08-04T10:00:00.000Z", w)).toBe(true);
    expect(isWithinAskTimeWindow("2026-06-04T10:00:00.000Z", w)).toBe(false);
  });

  it("describes the window with an INCLUSIVE end date so the prose never reads one day long", () => {
    const w = windowFor("formats this week");
    expect(describeAskTimeWindow(w)).toBe("this week (2026-08-03 to 2026-08-09)");
  });
});
