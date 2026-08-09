/**
 * lib/org/creator-reminders — the pure validation + calendar helpers behind
 * per-creator manager reminders.
 *
 * The bulk of this file is the TIMEZONE contract, because that is the part with
 * a known scar: BrandMembership.meetingTime's schema comment records "the UTC
 * bug we hit on dated to-dos". `dueOn` is a wall-clock "YYYY-MM-DD" with no
 * instant, and "due" is a string comparison against the READER's own local day —
 * so these tests pin that a reminder fires on its date in the reader's zone and
 * not a day early or late, from either side of the date line.
 */
import { describe, it, expect, afterAll } from "vitest";

/**
 * Run this whole file in a deliberately NON-UTC zone (the repo's established
 * pattern — see lib/__tests__/pay-cycle-monthly-boundary.test.ts). Under UTC the
 * local-vs-UTC assertions below would be tautologies that pass no matter how
 * `localCalendarDate` is implemented; west of UTC they genuinely diverge, so a
 * rewrite of that helper in terms of `toISOString()` FAILS here instead of
 * shipping a one-day-early reminder. Set before importing the module.
 */
const ORIGINAL_TZ = process.env.TZ;
process.env.TZ = "America/Los_Angeles";
afterAll(() => {
  process.env.TZ = ORIGINAL_TZ;
});

import {
  CREATOR_REMINDER_BODY_MAX,
  addCalendarDays,
  dueLabel,
  isReminderDue,
  localCalendarDate,
  parseCalendarDate,
  parseReminderBody,
  toReminderPayload,
} from "@/lib/org/creator-reminders";

describe("parseCalendarDate", () => {
  it("accepts a well-formed date and returns it VERBATIM (never a Date)", () => {
    const r = parseCalendarDate("2026-08-14");
    expect(r.error).toBeNull();
    expect(r.date).toBe("2026-08-14");
    // The whole design rests on this staying a string: a Date would carry an
    // instant, and an instant is what day-shifts.
    expect(typeof r.date).toBe("string");
  });

  it("trims surrounding whitespace", () => {
    expect(parseCalendarDate("  2026-08-14 ").date).toBe("2026-08-14");
  });

  it.each([
    ["2026-2-14", "single-digit month"],
    ["26-02-14", "2-digit year"],
    ["2026/02/14", "slashes"],
    ["2026-08-14T00:00:00Z", "an instant, not a date"],
    ["", "empty"],
    ["tomorrow", "prose"],
  ])("rejects %s (%s)", (value) => {
    const r = parseCalendarDate(value);
    expect(r.date).toBeNull();
    expect(r.error).toBeTruthy();
  });

  it.each([null, undefined, 42, {}, ["2026-08-14"]])(
    "rejects the non-string %s",
    (value) => {
      expect(parseCalendarDate(value).date).toBeNull();
    },
  );

  it("rejects a well-formed but NONEXISTENT day rather than rolling it over", () => {
    // Date.UTC("2026-02-30") silently becomes March 2 — the components have to
    // be read back or an impossible date gets stored and sorts wrong.
    expect(parseCalendarDate("2026-02-30").date).toBeNull();
    expect(parseCalendarDate("2026-13-01").date).toBeNull();
    expect(parseCalendarDate("2026-04-31").date).toBeNull();
  });

  it("accepts a real leap day and rejects a fake one", () => {
    expect(parseCalendarDate("2028-02-29").date).toBe("2028-02-29");
    expect(parseCalendarDate("2026-02-29").date).toBeNull();
  });

  it("rejects pre-1970 years so lexicographic ordering can never break", () => {
    expect(parseCalendarDate("1969-12-31").date).toBeNull();
  });

  it("names the field in its error so `today` and `dueOn` are distinguishable", () => {
    expect(parseCalendarDate("nope", "today").error).toContain("today");
    expect(parseCalendarDate("nope").error).toContain("dueOn");
  });
});

describe("parseReminderBody — untrusted free text", () => {
  it("trims and accepts ordinary text", () => {
    expect(parseReminderBody("  call about the missed session ").body).toBe(
      "call about the missed session",
    );
  });

  it.each(["", "   ", "\n\t "])("rejects the blank body %j", (v) => {
    expect(parseReminderBody(v).body).toBeNull();
  });

  it("accepts exactly the cap and rejects one over", () => {
    expect(parseReminderBody("x".repeat(CREATOR_REMINDER_BODY_MAX)).body)
      .toHaveLength(CREATOR_REMINDER_BODY_MAX);
    const over = parseReminderBody("x".repeat(CREATOR_REMINDER_BODY_MAX + 1));
    expect(over.body).toBeNull();
    expect(over.error).toContain(String(CREATOR_REMINDER_BODY_MAX));
  });

  it("does NOT strip or escape markup — storage is verbatim text", () => {
    // React escapes at render; mangling here would corrupt a legitimate
    // reminder like "ask about <brand> deal". The guarantee we need is that the
    // value survives untouched AND is never fed to dangerouslySetInnerHTML
    // (asserted by the component guard test).
    const raw = '<script>alert("x")</script> & <brand> deal';
    expect(parseReminderBody(raw).body).toBe(raw);
  });
});

describe("isReminderDue — the timezone contract", () => {
  it("is due on its own date", () => {
    expect(isReminderDue({ dueOn: "2026-08-14", doneAt: null }, "2026-08-14"))
      .toBe(true);
  });

  it("is NOT due the day before", () => {
    expect(isReminderDue({ dueOn: "2026-08-14", doneAt: null }, "2026-08-13"))
      .toBe(false);
  });

  it("stays due after its date (never silently expires)", () => {
    expect(isReminderDue({ dueOn: "2026-08-14", doneAt: null }, "2027-01-01"))
      .toBe(true);
  });

  it("is never due once acknowledged — a fired reminder cannot re-fire", () => {
    expect(
      isReminderDue({ dueOn: "2026-08-14", doneAt: new Date() }, "2026-08-14"),
    ).toBe(false);
    expect(
      isReminderDue({ dueOn: "2026-01-01", doneAt: new Date() }, "2027-01-01"),
    ).toBe(false);
  });

  it("crosses month and year boundaries correctly as a string compare", () => {
    expect(isReminderDue({ dueOn: "2026-08-31", doneAt: null }, "2026-09-01"))
      .toBe(true);
    expect(isReminderDue({ dueOn: "2027-01-01", doneAt: null }, "2026-12-31"))
      .toBe(false);
  });

  it("*** fires on the 14th for a manager in UTC+13 AND one in UTC-11 ***", () => {
    // The whole point of storing a wall-clock date. At the SAME instant
    // (2026-08-13T12:00Z) these two managers are living on different calendar
    // days; each is judged against their OWN day, not against UTC.
    const kiritimati = "2026-08-14"; // UTC+14 — already the 14th
    const midway = "2026-08-13"; // UTC-11 — still the 13th
    const reminder = { dueOn: "2026-08-14", doneAt: null };
    expect(isReminderDue(reminder, kiritimati)).toBe(true);
    expect(isReminderDue(reminder, midway)).toBe(false);
  });
});

describe("localCalendarDate — reads the LOCAL clock, never UTC", () => {
  it("runs under the non-UTC zone this file pins (else the tests below are tautologies)", () => {
    expect(process.env.TZ).toBe("America/Los_Angeles");
    // Sanity: the zone is actually in effect for Date, not just in env.
    expect(new Date(2026, 7, 14, 23, 30, 0).toISOString()).toBe(
      "2026-08-15T06:30:00.000Z",
    );
  });

  it("formats zero-padded YYYY-MM-DD", () => {
    expect(localCalendarDate(new Date(2026, 2, 5, 13, 0, 0))).toBe("2026-03-05");
  });

  it("*** reports the LOCAL day when UTC has ALREADY rolled over ***", () => {
    // 23:30 local on the 14th in UTC-7 is already 06:30 on the 15th in UTC.
    // A toISOString()-based implementation returns the 15th here and would fire
    // every reminder a full day early for this manager all evening.
    const lateEvening = new Date(2026, 7, 14, 23, 30, 0);
    expect(lateEvening.toISOString().slice(0, 10)).toBe("2026-08-15");
    expect(localCalendarDate(lateEvening)).toBe("2026-08-14");
    expect(localCalendarDate(lateEvening)).not.toBe(
      lateEvening.toISOString().slice(0, 10),
    );
  });

  it("reports the LOCAL day just after local midnight", () => {
    expect(localCalendarDate(new Date(2026, 7, 15, 0, 15, 0))).toBe("2026-08-15");
  });

  it("a reminder for the 14th is NOT due at 23:30 local on the 13th", () => {
    // End-to-end of the two helpers: the exact "8 hours early" failure the
    // feature brief called out.
    const today = localCalendarDate(new Date(2026, 7, 13, 23, 30, 0));
    expect(isReminderDue({ dueOn: "2026-08-14", doneAt: null }, today)).toBe(
      false,
    );
  });

  it("...and IS due one minute later, at 00:01 local on the 14th", () => {
    const today = localCalendarDate(new Date(2026, 7, 14, 0, 1, 0));
    expect(isReminderDue({ dueOn: "2026-08-14", doneAt: null }, today)).toBe(
      true,
    );
  });
});

describe("addCalendarDays — snooze arithmetic", () => {
  it("adds a day", () => {
    expect(addCalendarDays("2026-08-14", 1)).toBe("2026-08-15");
  });

  it("rolls over a month end", () => {
    expect(addCalendarDays("2026-08-31", 1)).toBe("2026-09-01");
  });

  it("rolls over a year end", () => {
    expect(addCalendarDays("2026-12-31", 1)).toBe("2027-01-01");
  });

  it("handles the leap day", () => {
    expect(addCalendarDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addCalendarDays("2026-02-28", 1)).toBe("2026-03-01");
  });

  it("snoozing an OVERDUE reminder moves it to tomorrow, not to its old date+1", () => {
    // The dashboard snoozes relative to TODAY, so a 5-day-overdue reminder
    // reappears tomorrow rather than immediately re-firing.
    const today = "2026-08-20";
    expect(addCalendarDays(today, 1)).toBe("2026-08-21");
    expect(isReminderDue({ dueOn: "2026-08-21", doneAt: null }, today)).toBe(
      false,
    );
  });

  it("crosses a DST boundary without shifting (there is no instant to shift)", () => {
    // US DST 2026 starts Mar 8 and ends Nov 1. Pure calendar math either way.
    expect(addCalendarDays("2026-03-07", 1)).toBe("2026-03-08");
    expect(addCalendarDays("2026-10-31", 1)).toBe("2026-11-01");
  });
});

describe("dueLabel", () => {
  it("labels today, yesterday and older", () => {
    expect(dueLabel("2026-08-14", "2026-08-14")).toBe("Today");
    expect(dueLabel("2026-08-13", "2026-08-14")).toBe("Yesterday");
    expect(dueLabel("2026-08-09", "2026-08-14")).toBe("5 days overdue");
  });

  it("labels a future date without pretending it is due", () => {
    expect(dueLabel("2026-08-20", "2026-08-14")).toBe("Due 2026-08-20");
  });
});

describe("toReminderPayload", () => {
  it("passes dueOn through untouched and ISO-serializes the instants", () => {
    const p = toReminderPayload({
      id: "r1",
      dueOn: "2026-08-14",
      body: "check in about the missed call",
      doneAt: null,
      createdAt: new Date("2026-08-01T10:00:00.000Z"),
    });
    expect(p).toEqual({
      id: "r1",
      dueOn: "2026-08-14",
      body: "check in about the missed call",
      doneAt: null,
      createdAt: "2026-08-01T10:00:00.000Z",
    });
  });

  it("serializes doneAt when acknowledged", () => {
    const p = toReminderPayload({
      id: "r2",
      dueOn: "2026-08-14",
      body: "x",
      doneAt: new Date("2026-08-14T12:00:00.000Z"),
      createdAt: new Date("2026-08-01T10:00:00.000Z"),
    });
    expect(p.doneAt).toBe("2026-08-14T12:00:00.000Z");
  });

  it("*** carries NO author field — the payload never implies these are shared ***", () => {
    const p = toReminderPayload({
      id: "r3",
      dueOn: "2026-08-14",
      body: "x",
      doneAt: null,
      createdAt: new Date("2026-08-01T10:00:00.000Z"),
    });
    // A reminder is only ever returned to its author, so an author name would be
    // noise — and emitting one would make a future reader think widening the
    // query to the whole org is safe.
    expect(Object.keys(p).sort()).toEqual([
      "body",
      "createdAt",
      "doneAt",
      "dueOn",
      "id",
    ]);
  });
});
