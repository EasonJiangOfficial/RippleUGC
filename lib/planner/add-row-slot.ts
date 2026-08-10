/**
 * Where an explicitly-requested planner row lands — "Add row".
 *
 * BACKGROUND. The planner already fills a creator's day for them: setting
 * `Campaign.dailyVideos = N` makes `lib/posts/ensure-daily-rows.ts` create N
 * real, empty draft rows for TODAY on the next planner load. That system is a
 * DEFICIT: it stops the moment today holds N rows, and it never exceeds the
 * target. There is deliberately no way to ask it for "one more".
 *
 * "Add row" is that missing affordance. It is an explicit user action, so it
 * is NOT bounded by `dailyVideos` — a creator who wants a fourth row on a
 * 3/day campaign gets a fourth row. The daily target is a FLOOR the system
 * guarantees, not a CEILING the user is held to.
 *
 * WHERE THE ROW LANDS. Today, at the first free local hour in the creative
 * window 09:00–23:00. "Free" means no existing row (any campaign, any status,
 * including already-posted ones) is scheduled inside that local hour — the
 * same "a filled slot stays filled" rule `ensureDailyRows` counts by. So on a
 * 3/day campaign whose 09:00/13:00/17:00 rows already exist, Add row lands at
 * 10:00 rather than stacking a second row on 09:00.
 *
 * WHEN TODAY IS COMPLETELY FULL. All fifteen hours occupied is a real (if
 * rare) state, and refusing there would make the button lie. We roll forward
 * a day at a time, up to `ADD_ROW_MAX_DAY_LOOKAHEAD`. Tomorrow's rows still
 * render in the SAME "Up next" section (its window is 48h), so the row the
 * user asked for is still visible immediately — it just isn't stacked on top
 * of an existing one. Past the lookahead we stop searching and place the row
 * at today 23:00; a duplicate timestamp is worse than losing the click, but
 * only barely, and it keeps "press the button, get a row" unconditionally
 * true.
 *
 * Pure module — no I/O, no React, no DOM, no clock reads beyond the `today`
 * the caller supplies.
 */
import { placeholderScheduledAt } from "./placeholder-rows";

/** First hour of the creative window. Matches `slotLocalHour`'s slot 0. */
export const ADD_ROW_FIRST_HOUR = 9;

/**
 * Last hour we will schedule into. Matches the clamp in `slotLocalHour` /
 * `placeholderScheduledAt` so a row can never spill onto the next local day.
 */
export const ADD_ROW_LAST_HOUR = 23;

/** How many days forward we search before giving up. */
export const ADD_ROW_MAX_DAY_LOOKAHEAD = 14;

/**
 * Hour-spacing identity: with `perDay = 12` the generator's step is exactly
 * 12/12 = 1 hour, so slot `h - 9` resolves to local hour `h`. Delegating to
 * `placeholderScheduledAt` keeps ONE local-time construction site in the
 * client, so an Add-row draft and a daily row can never drift apart on a DST
 * boundary or in a far-western timezone.
 */
const HOURLY_PER_DAY = 12;

export interface AddRowSlotArgs {
  /** Today's local date, `YYYY-MM-DD`. */
  readonly today: string;
  /**
   * `scheduledAt` of every row already on the planner — every campaign, every
   * status, including POSTED. Unparseable values are ignored rather than
   * throwing: a broken date must not be able to block the button.
   */
  readonly scheduledAtIsos: ReadonlyArray<string>;
}

export interface AddRowSlot {
  /** Local date the row was placed on, `YYYY-MM-DD`. */
  readonly date: string;
  /** Local hour (9–23). */
  readonly hour: number;
  /** ISO timestamp to send to POST /api/posts/draft. */
  readonly scheduledAt: string;
  /** True when today was full and we had to roll onto a later day. */
  readonly rolledToLaterDay: boolean;
  /**
   * True when even the lookahead was exhausted and we fell back to today
   * 23:00 — the only case where the new row can share a timestamp with an
   * existing one.
   */
  readonly exhausted: boolean;
}

/** Local-date string (`YYYY-MM-DD`) for a Date, in the caller's timezone. */
function localDateString(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * The `YYYY-MM-DD@H` local-hour bucket an existing row occupies, or null when
 * the timestamp cannot be parsed. Minutes are discarded on purpose: a row at
 * 09:30 occupies the 09:00 slot, so Add row moves to 10:00 rather than
 * squeezing in beside it.
 */
export function localHourKey(iso: string): string | null {
  const at = new Date(iso);
  const ms = at.getTime();
  if (!Number.isFinite(ms)) return null;
  return `${localDateString(at)}@${at.getHours()}`;
}

/** ISO timestamp for `hour` local on `date` (`YYYY-MM-DD`). */
export function addRowScheduledAt(date: string, hour: number): string {
  return placeholderScheduledAt(date, hour - ADD_ROW_FIRST_HOUR, HOURLY_PER_DAY);
}

/** The local date `offset` days after `today`. */
function addDays(today: string, offset: number): string {
  const [y, m, d] = today.split("-").map((n) => parseInt(n, 10));
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    return today;
  }
  // Constructed in LOCAL time so month/DST rollover is the browser's problem.
  return localDateString(new Date(y, m - 1, d + offset));
}

/**
 * Pick the slot an explicit "Add row" click should create a draft in.
 *
 * Deterministic and total: always returns a slot, never throws, never returns
 * null. See the module header for the today-first / roll-forward rule.
 */
export function nextAddRowSlot(args: AddRowSlotArgs): AddRowSlot {
  const taken = new Set<string>();
  for (const iso of args.scheduledAtIsos) {
    const key = localHourKey(iso);
    if (key !== null) taken.add(key);
  }

  for (let dayOffset = 0; dayOffset < ADD_ROW_MAX_DAY_LOOKAHEAD; dayOffset++) {
    const date = addDays(args.today, dayOffset);
    for (let hour = ADD_ROW_FIRST_HOUR; hour <= ADD_ROW_LAST_HOUR; hour++) {
      if (taken.has(`${date}@${hour}`)) continue;
      return {
        date,
        hour,
        scheduledAt: addRowScheduledAt(date, hour),
        rolledToLaterDay: dayOffset > 0,
        exhausted: false,
      };
    }
  }

  // Every hour of every day in the lookahead is occupied. Give the user the
  // row they asked for anyway, at the end of today.
  return {
    date: args.today,
    hour: ADD_ROW_LAST_HOUR,
    scheduledAt: addRowScheduledAt(args.today, ADD_ROW_LAST_HOUR),
    rolledToLaterDay: false,
    exhausted: true,
  };
}

/** Minimal campaign shape the seeding rule reads. */
export interface AddRowCampaign {
  readonly id: string;
}

/**
 * Which campaign a new Add-row draft should be attached to.
 *
 * Mirrors the rule `BrandTable`'s "+ New page" already follows: seed the
 * campaign only when it is UNAMBIGUOUS. With exactly one campaign there is
 * nothing to choose, so attaching it is strictly better — the row counts
 * toward that campaign's day, which is what stops `ensureDailyRows` topping
 * the day back up to `dailyVideos` and quietly turning one click into two
 * rows. With zero or several campaigns we send no id; POST /api/posts/draft
 * accepts that, and the slideout opens with its campaign picker unset so the
 * user picks rather than us guessing.
 */
export function seedCampaignIdForAddRow(
  campaigns: ReadonlyArray<AddRowCampaign>,
): string {
  return campaigns.length === 1 ? campaigns[0].id : "";
}
