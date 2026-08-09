/**
 * lib/discord/commands/when.ts — turn `/remind`'s `when:` free text into the
 * wall-clock "YYYY-MM-DD" calendar date CreatorReminder.dueOn stores.
 *
 * PURE calendar math on strings. It never constructs a local Date, never calls
 * toISOString(), and never produces an instant — because `dueOn` is not an
 * instant. See lib/org/creator-reminders.ts's timezone note: a reminder for the
 * 14th is due at 00:00 on the 14th for whoever reads it, and the moment you put
 * a timestamp in the middle you have re-introduced the day-shift bug this repo
 * already hit once on dated to-dos.
 *
 * ═══ THE ONE HONEST LIMITATION: WHOSE "TODAY"? ═════════════════════════════
 * The web composer sends the BROWSER's own local calendar day, so "today" there
 * is unambiguous. A Discord interaction carries no timezone at all — not in the
 * payload, not in any scope we request — so a relative phrase must be resolved
 * against SOME reference day, and the only one available on the server is UTC.
 * A manager in UTC-5 typing `when:today` at 20:00 local is, in UTC, already on
 * tomorrow; their reminder would land a day late.
 *
 * Two deliberate mitigations rather than a silent approximation:
 *   1. EVERY confirmation echoes the RESOLVED ABSOLUTE DATE ("Reminder set for
 *      Sam on 2026-08-14"), so an off-by-one is visible in the same second it
 *      is made instead of three days later.
 *   2. An explicit `YYYY-MM-DD` is always accepted and is never adjusted, so
 *      there is a zero-ambiguity escape hatch on every command.
 * The real fix is a stored per-user timezone; that is a product decision and a
 * separate change, and it slots in HERE (one `today` argument) when it lands.
 *
 * Accepted, in order of precedence:
 *   · `2026-08-14`         exact, validated by the shared parseCalendarDate
 *   · `today` / `tod`      the reference day
 *   · `tomorrow` / `tmr`   +1
 *   · `3d` `+3d` `3 days` `in 3 days`     +N days
 *   · `2w` `+2w` `2 weeks` `in 2 weeks`   +7N days
 *   · `friday` `fri` `next friday`        the NEXT such weekday, strictly after
 *                                          the reference day
 * Anything else is a NAMED error the caller shows the manager — never a
 * silently-defaulted "today", which would put a real reminder on the wrong day.
 */
import { parseCalendarDate, addCalendarDays } from "@/lib/org/creator-reminders";

/**
 * The reference calendar day, in UTC, as "YYYY-MM-DD".
 *
 * UTC getters explicitly (not the local ones lib/org/creator-reminders'
 * localCalendarDate uses): that helper reads a BROWSER clock, where local IS
 * the user's day. Here the clock is a server's, so "local" would mean whatever
 * timezone the deploy happens to run in — a value that can change without any
 * code change. Pinning it to UTC makes the behaviour identical everywhere and
 * makes the caveat above statable in one sentence.
 */
export function utcCalendarDate(now: Date = new Date()): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  const d = String(now.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Furthest a relative phrase may reach. A typo like `9999d` should be a clear
 * error, not a reminder scheduled past the heat death of the roster.
 */
export const MAX_RELATIVE_DAYS = 730;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Weekday name → index, Sunday = 0 (matches Date#getUTCDay). */
const WEEKDAYS: ReadonlyArray<readonly [string, number]> = [
  ["sunday", 0],
  ["sun", 0],
  ["monday", 1],
  ["mon", 1],
  ["tuesday", 2],
  ["tues", 2],
  ["tue", 2],
  ["wednesday", 3],
  ["weds", 3],
  ["wed", 3],
  ["thursday", 4],
  ["thurs", 4],
  ["thur", 4],
  ["thu", 4],
  ["friday", 5],
  ["fri", 5],
  ["saturday", 6],
  ["sat", 6],
];

/** Day-of-week (Sun=0) of a "YYYY-MM-DD" string. Pure calendar math. */
function dayOfWeek(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

const WHEN_HELP =
  "Try `today`, `tomorrow`, a weekday like `friday`, `3d` / `2w`, or an exact date like `2026-08-14`.";

export type ParsedWhen =
  | { date: string; error: null }
  | { date: null; error: string };

/**
 * Resolve a `when:` phrase to "YYYY-MM-DD".
 *
 * `today` defaults to the UTC calendar day but is injectable so tests pin it
 * (and so a future per-user timezone has exactly one seam to plug into).
 */
export function parseWhenPhrase(
  raw: unknown,
  today: string = utcCalendarDate(),
): ParsedWhen {
  if (typeof raw !== "string") {
    return { date: null, error: `I couldn't read that date. ${WHEN_HELP}` };
  }
  // Collapse internal runs of whitespace so "in  3   days" behaves like
  // "in 3 days"; lowercase so "Friday" and "FRI" are the same word.
  const text = raw.trim().toLowerCase().replace(/\s+/g, " ");
  if (text.length === 0) {
    return { date: null, error: `I couldn't read that date. ${WHEN_HELP}` };
  }

  // 1) An exact ISO date wins outright and is passed through UNCHANGED — no
  //    timezone reasoning is applied to a date the manager typed in full.
  //    Delegated to the shared validator so "2026-02-30" is rejected here for
  //    exactly the same reason it is rejected on the web composer.
  if (DATE_RE.test(text)) {
    const parsed = parseCalendarDate(text);
    if (parsed.error !== null) {
      return { date: null, error: `\`${raw.trim()}\` isn't a real date.` };
    }
    return { date: parsed.date, error: null };
  }

  if (text === "today" || text === "tod" || text === "now") {
    return { date: today, error: null };
  }
  if (text === "tomorrow" || text === "tmr" || text === "tmrw" || text === "tom") {
    return { date: addCalendarDays(today, 1), error: null };
  }

  // 2) Relative offsets. One regex covers `3d`, `+3d`, `3 days`, `in 3 days`,
  //    and the week forms, so there is no ladder of near-duplicate branches to
  //    fall out of sync.
  const rel = /^(?:in )?\+?(\d{1,4}) ?(d|day|days|w|week|weeks)$/.exec(text);
  if (rel) {
    const n = Number(rel[1]);
    const days = rel[2].startsWith("w") ? n * 7 : n;
    if (days < 1) {
      // "0d" is almost certainly a slip for "today"; say so instead of guessing.
      return { date: null, error: `Use \`today\` rather than \`${raw.trim()}\`.` };
    }
    if (days > MAX_RELATIVE_DAYS) {
      return {
        date: null,
        error: `That's more than ${MAX_RELATIVE_DAYS} days out — use an exact date like \`2026-08-14\`.`,
      };
    }
    return { date: addCalendarDays(today, days), error: null };
  }

  // 3) Weekday names. "next friday" and "friday" mean the same thing on
  //    purpose: the NEXT Friday strictly after today. Treating a bare weekday
  //    as "today, if today is Friday" is the reading that silently fires a
  //    reminder the instant it is set, which is never what was meant.
  const weekdayText = text.startsWith("next ") ? text.slice(5) : text;
  const weekday = WEEKDAYS.find(([label]) => label === weekdayText);
  if (weekday) {
    const target = weekday[1];
    const current = dayOfWeek(today);
    const delta = ((target - current + 7) % 7) || 7;
    return { date: addCalendarDays(today, delta), error: null };
  }

  return {
    date: null,
    error: `I couldn't read \`${raw.trim().slice(0, 40)}\` as a date. ${WHEN_HELP}`,
  };
}
