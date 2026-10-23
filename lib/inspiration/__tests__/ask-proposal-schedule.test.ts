/**
 * `normalizeProposalSchedule` — the only place raw `startDate` / `perDay` from
 * the model are read.
 *
 * The three decisions this file exists to pin, because each one is a place the
 * feature can quietly start lying:
 *
 *   ① A PAST DATE (AND TODAY) IS REFUSED, NOT CLAMPED. Clamping makes the
 *      ANSWER wrong instead of the rows wrong, and leaves the card printing a
 *      date the confirm door will not use.
 *   ② `YYYY-MM-DD` IS RESOLVED IN `America/New_York`, the same zone
 *      `HANDOFF_SHEET_TIMEZONE` already pins for every scheduled post's staff
 *      sheet cells. Reading it as UTC is what lands a row a day early.
 *   ③ `perDay` IS CLAMPED, NOT REFUSED — it is a rate, so nothing the creator
 *      reads becomes false when it moves. 0, negatives and fractions become 1
 *      rather than a divide-by-zero or an infinite spread.
 */
import { describe, it, expect } from "vitest";

import {
  normalizeProposalSchedule,
  ASK_PROPOSAL_TIMEZONE,
  MAX_ASK_PROPOSAL_PER_DAY,
  MAX_ASK_PROPOSAL_ROWS,
} from "@/lib/inspiration/ask-proposal";
import { HANDOFF_SHEET_TIMEZONE } from "@/lib/sheets/handoff-writer";

/** 2026-08-17, 18:00 ET (22:00 UTC — a summer date, so ET is UTC-4). */
const ET_AFTERNOON = new Date("2026-08-17T22:00:00.000Z");

describe("⛳ the zone is the repo's existing one, not a new convention", () => {
  it("matches HANDOFF_SHEET_TIMEZONE exactly", () => {
    // Re-declared rather than imported (handoff-writer pulls Prisma and the
    // Sheets client into the worker and two routes). This is the pin that
    // stops the duplicate drifting.
    expect(ASK_PROPOSAL_TIMEZONE).toBe(HANDOFF_SHEET_TIMEZONE);
  });

  it("⚠️ resolves 'today' in ET, not UTC", () => {
    // 22:00 on the 17th in New York is already 02:00 on the 18th in UTC. The
    // two readings disagree about what day it is, and this is the hour that
    // proves which one runs.
    const lateUtc = new Date("2026-08-18T02:00:00.000Z");

    // ET says today is the 17th, so the 18th is tomorrow and is USABLE. A UTC
    // reading calls today the 18th and would refuse this outright — the
    // creator asks for tomorrow at 10pm and silently gets no schedule.
    expect(normalizeProposalSchedule({ startDate: "2026-08-18" }, lateUtc).schedule)
      .toEqual({ startDate: "2026-08-18", perDay: 1 });

    // And the refusal for today NAMES the ET day, not the UTC one.
    const today = normalizeProposalSchedule({ startDate: "2026-08-17" }, lateUtc);
    expect(today.schedule).toBeNull();
    expect(today.refusal).toContain("today is 2026-08-17");

    // The same instant, one line of proof that this is not an off-by-one that
    // happens to pass: "tomorrow" derived with no startDate is the 18th too.
    expect(normalizeProposalSchedule({ perDay: 1 }, lateUtc).schedule?.startDate)
      .toBe("2026-08-18");
  });
});

describe("⛳ a past date is refused, never clamped forward", () => {
  it("yesterday stores no schedule and returns a sentence for the model", () => {
    const r = normalizeProposalSchedule({ startDate: "2026-08-16" }, ET_AFTERNOON);

    expect(r.schedule).toBeNull();
    expect(r.refusal).toBeTruthy();
    // ⛔ The refusal must NOT hand back a substitute date the model could
    // relay as the answer. It says what will happen instead, in words.
    expect(r.refusal).toContain("about an hour after");
  });

  it("TODAY is refused too — the card and the door must agree on the day", () => {
    const r = normalizeProposalSchedule({ startDate: "2026-08-17" }, ET_AFTERNOON);
    expect(r.schedule).toBeNull();
  });

  it("tomorrow is the earliest date that is accepted", () => {
    const r = normalizeProposalSchedule({ startDate: "2026-08-18" }, ET_AFTERNOON);
    expect(r.schedule).toEqual({ startDate: "2026-08-18", perDay: 1 });
    expect(r.refusal).toBeNull();
  });

  it("a date that is not a real day is refused, not coerced", () => {
    // `parseDateISO` range-checks only (day 1..31), so Feb 31 passes it. This
    // is the round-trip that catches it.
    for (const bad of ["2026-02-31", "2026-13-01", "17/08/2026", "tomorrow", ""]) {
      expect(normalizeProposalSchedule({ startDate: bad }, ET_AFTERNOON).schedule).toBeNull();
    }
  });

  it("a non-string startDate is refused rather than stringified", () => {
    for (const bad of [20260818, { d: "2026-08-18" }, ["2026-08-18"], true]) {
      expect(
        normalizeProposalSchedule({ startDate: bad }, ET_AFTERNOON).schedule,
      ).toBeNull();
    }
  });
});

describe("⛳ perDay is clamped, and the clamped value is what is stored", () => {
  const on = (perDay: unknown) =>
    normalizeProposalSchedule({ startDate: "2026-08-18", perDay }, ET_AFTERNOON)
      .schedule?.perDay;

  it("0 and negatives become 1, never a divide-by-zero or an endless spread", () => {
    expect(on(0)).toBe(1);
    expect(on(-3)).toBe(1);
  });

  it("fractions floor, and a fraction below 1 becomes 1", () => {
    expect(on(2.9)).toBe(2);
    expect(on(0.5)).toBe(1);
  });

  it("non-numbers become 1 rather than being coerced", () => {
    expect(on("3")).toBe(1);
    expect(on(NaN)).toBe(1);
    expect(on(Infinity)).toBe(1);
    expect(on(null)).toBe(1);
  });

  it("above the ceiling is capped, and the ceiling is the row cap", () => {
    expect(on(999)).toBe(MAX_ASK_PROPOSAL_PER_DAY);
    // Same number on purpose: a proposal cannot hold more rows than this, so a
    // higher rate is indistinguishable from it.
    expect(MAX_ASK_PROPOSAL_PER_DAY).toBe(MAX_ASK_PROPOSAL_ROWS);
  });

  it("a usable rate survives untouched", () => {
    expect(on(3)).toBe(3);
  });
});

describe("⛳ what counts as 'no schedule was asked for'", () => {
  it("neither argument is not a refusal — it leaves the door's default alone", () => {
    const r = normalizeProposalSchedule({}, ET_AFTERNOON);
    expect(r.schedule).toBeNull();
    expect(r.refusal).toBeNull();
  });

  it("perDay alone starts the run TOMORROW", () => {
    // The only reading under which "3 per day" is true of every day of the run:
    // a partial first day lands fewer than 3, or crams 3 into an evening.
    const r = normalizeProposalSchedule({ perDay: 3 }, ET_AFTERNOON);
    expect(r.schedule).toEqual({ startDate: "2026-08-18", perDay: 3 });
  });

  it("perDay alone rolls the month correctly", () => {
    const r = normalizeProposalSchedule(
      { perDay: 2 },
      new Date("2026-08-31T22:00:00.000Z"),
    );
    expect(r.schedule?.startDate).toBe("2026-09-01");
  });
});
