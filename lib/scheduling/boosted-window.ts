/**
 * lib/scheduling/boosted-window.ts — WHEN SWELLO WILL ACCEPT A BOOSTED POST.
 *
 * Incident 2026-10-04: a boosted post due 10:16Z (06:16 ET) never reached
 * Swello. It sat outside Swello's posting window AND two hours from a sibling
 * post on the same three accounts. Swello answers that with a confirmation
 * request (`outside_posting_window` / `posts_too_close`), not an accept, so the
 * post stalled. Ripple must never book a slot Swello will refuse or ask about.
 *
 * The limits come from Swello's own `GET /v1/capabilities`
 * (`lib/swello/capabilities.ts`). This module only does the arithmetic, so the
 * server and the `"use client"` compose surfaces share one implementation.
 *
 * ⚠️ PURE BY CONTRACT, like `./lead-time.ts`: no prisma, no next/server.
 *
 * ⚠️ WALL CLOCK FOR THE WINDOW, INSTANTS FOR THE SPACING. "08:00 to 02:00
 * Eastern" is a wall-clock rule, so it is read through `Intl` in Swello's zone
 * and is DST-correct on both transitions. "6 hours apart" is a duration, so it
 * is plain epoch-millisecond arithmetic.
 */

export interface BoostedLimits {
  /** Minimum hours between two boosted posts on one remote account. */
  readonly spacingHours: number;
  /** Posting window as "HH:MM" wall clock in `timezone`. close < open wraps past midnight. */
  readonly windowOpen: string;
  readonly windowClose: string;
  readonly timezone: string;
  /** Swello's own lead floor. Ripple's 3-hour rule (lead-time.ts) is stricter and still applies. */
  readonly minLeadHours: number;
  readonly maxDaysOut: number;
  /** Swello's `stale_after_hours`: a post still not out this long after its
   * time will not go out. Optional so older literals keep compiling; absent
   * reads as 24 (the value Swello returned on 2026-10-19). */
  readonly staleAfterHours?: number;
  /** Where these values came from on this read. */
  readonly source: "live" | "cached" | "fallback";
}

/**
 * LAST-KNOWN FALLBACK ONLY. Read from Swello `GET /v1/capabilities`
 * (version "2026-09-10") on 2026-10-05: `limits.spacing_warning_hours: 6`,
 * `limits.posting_window_et: { open: "08:00", close: "02:00" }`,
 * `limits.timezone: "America/New_York"`, `limits.min_lead_hours: 2`,
 * `limits.max_days_out: 120`. The live endpoint is the source of truth; these
 * are used only when it cannot be read and no earlier read is cached.
 */
export const LAST_KNOWN_BOOSTED_LIMITS: BoostedLimits = {
  spacingHours: 6,
  windowOpen: "08:00",
  windowClose: "02:00",
  timezone: "America/New_York",
  minLeadHours: 2,
  maxDaysOut: 120,
  staleAfterHours: 24,
  source: "fallback",
};

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function hhmm(value: string): number {
  const [h, m] = value.split(":").map(Number);
  return h * 60 + m;
}

function wall(ms: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric",
  }).formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { y: get("year"), mo: get("month"), d: get("day"), minute: get("hour") * 60 + get("minute") };
}

/** The instant a wall-clock time occurs in `timeZone`. Not used inside a DST gap (08:00 never is). */
function zonedInstant(y: number, mo: number, d: number, minuteOfDay: number, timeZone: string): number {
  const guess = Date.UTC(y, mo - 1, d, 0, minuteOfDay);
  const offsetAt = (ms: number) => {
    const w = wall(ms, timeZone);
    return Date.UTC(w.y, w.mo - 1, w.d, 0, w.minute) - Math.floor(ms / 60_000) * 60_000;
  };
  const first = guess - offsetAt(guess);
  return guess - offsetAt(first);
}

/** True when `ms` is inside the posting window. Open is inclusive, close exclusive. */
export function inBoostedPostingWindow(ms: number, limits: BoostedLimits): boolean {
  const m = wall(ms, limits.timezone).minute;
  const open = hhmm(limits.windowOpen);
  const close = hhmm(limits.windowClose);
  return open <= close ? m >= open && m < close : m >= open || m < close;
}

/** `ms` itself when inside the window, else the next window opening. */
export function nextBoostedWindowOpen(ms: number, limits: BoostedLimits): number {
  if (inBoostedPostingWindow(ms, limits)) return ms;
  const open = hhmm(limits.windowOpen);
  const w = wall(ms, limits.timezone);
  for (let day = 0; day < 3; day++) {
    const date = new Date(Date.UTC(w.y, w.mo - 1, w.d + day));
    const at = zonedInstant(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), open, limits.timezone);
    if (at > ms) return at;
  }
  return ms;
}

/** Another boosted post on one of the same remote accounts. */
export interface BoostedSibling {
  readonly at: number;
  /** The account handle, for the refusal sentence. */
  readonly handle: string;
}

/** The earliest instant at or after `fromMs` that is in the window and clear of every sibling. */
export function nextBoostedSlot(fromMs: number, limits: BoostedLimits, siblings: readonly BoostedSibling[]): number {
  const gap = limits.spacingHours * HOUR_MS;
  let t = fromMs;
  // ponytail: bounded scan, fine for the handful of siblings one account has in two weeks.
  for (let i = 0; i < 500; i++) {
    t = nextBoostedWindowOpen(t, limits);
    const clashes = siblings.filter((s) => Math.abs(s.at - t) < gap);
    if (!clashes.length) return t;
    t = Math.max(...clashes.map((s) => s.at)) + gap;
  }
  return t;
}

export type BoostedSlotCode = "BOOSTED_OUTSIDE_POSTING_WINDOW" | "BOOSTED_POSTS_TOO_CLOSE" | "BOOSTED_TOO_FAR_OUT";

export interface BoostedSlotProblem {
  readonly code: BoostedSlotCode;
  readonly message: string;
  /** ISO instant of the next slot that passes every rule, or null when none applies. */
  readonly nextAllowedAt: string | null;
  /** The clashing account's handle, on BOOSTED_POSTS_TOO_CLOSE only. */
  readonly handle?: string;
}

function hourLabel(value: string): string {
  const total = hhmm(value);
  const h = Math.floor(total / 60);
  const m = total % 60;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "AM" : "PM"}`;
}

function zoneLabel(timeZone: string): { long: string; short: string } {
  return timeZone === "America/New_York" ? { long: "Eastern", short: "ET" } : { long: timeZone, short: timeZone };
}

/** "Mon, Oct 6, 8:00 AM ET" in Swello's zone. Browsers may re-say `nextAllowedAt` in the creator's zone. */
export function formatBoostedInstant(ms: number, limits: BoostedLimits): string {
  const text = new Intl.DateTimeFormat("en-US", {
    timeZone: limits.timezone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  }).format(new Date(ms));
  return `${text} ${zoneLabel(limits.timezone).short}`;
}

/** One line for the composer: the two rules, in the words the refusals use. */
export function boostedConstraintSummary(limits: BoostedLimits): string {
  return `Boosted posting runs ${hourLabel(limits.windowOpen)} to ${hourLabel(limits.windowClose)} ${zoneLabel(limits.timezone).long}, ` +
    `with at least ${limits.spacingHours} hours between boosted posts on the same account.`;
}

/**
 * Why Swello would refuse or question this slot, or null when it is clear.
 *
 * `earliestMs` is the caller's lead floor (now + 3 h from lead-time.ts). The
 * lead rule itself is refused by the existing lead-time check; it is used here
 * only so the suggested slot is never one that check would then refuse.
 */
export function findBoostedSlotProblem(input: {
  at: number;
  now: number;
  earliestMs: number;
  limits: BoostedLimits;
  siblings: readonly BoostedSibling[];
}): BoostedSlotProblem | null {
  const { at, now, limits, siblings } = input;
  const lead = Math.max(input.earliestMs, now + limits.minLeadHours * HOUR_MS);
  const latest = now + limits.maxDaysOut * DAY_MS;
  const suggest = () => {
    const next = nextBoostedSlot(Math.max(at, lead), limits, siblings);
    return next <= latest ? next : null;
  };
  if (at > latest) {
    return {
      code: "BOOSTED_TOO_FAR_OUT",
      message: `Boosted posts can be booked up to ${limits.maxDaysOut} days ahead. Pick ${formatBoostedInstant(latest, limits)} or earlier.`,
      nextAllowedAt: null,
    };
  }
  if (!inBoostedPostingWindow(at, limits)) {
    const next = suggest();
    return {
      code: "BOOSTED_OUTSIDE_POSTING_WINDOW",
      message: `Boosted posts go out between ${hourLabel(limits.windowOpen)} and ${hourLabel(limits.windowClose)} ${zoneLabel(limits.timezone).long}.` +
        (next ? ` The earliest slot is ${formatBoostedInstant(next, limits)}.` : ""),
      nextAllowedAt: next ? new Date(next).toISOString() : null,
    };
  }
  const gap = limits.spacingHours * HOUR_MS;
  const clash = siblings.find((s) => Math.abs(s.at - at) < gap);
  if (clash) {
    const next = suggest();
    return {
      code: "BOOSTED_POSTS_TOO_CLOSE",
      message: `Boosted posts on @${clash.handle.replace(/^@/, "")} need ${limits.spacingHours} hours between them.` +
        (next ? ` The next free slot is ${formatBoostedInstant(next, limits)}.` : ""),
      nextAllowedAt: next ? new Date(next).toISOString() : null,
      handle: clash.handle.replace(/^@/, ""),
    };
  }
  return null;
}

/**
 * The INFO line Drive writes when it moves a boosted slot, e.g. "Moved from
 * Mon, Oct 12, 7:16 AM ET to Mon, Oct 12, 8:00 AM ET: boosted posting runs
 * 8 AM to 2 AM Eastern." `planned` marks a time the creator set in the planner.
 */
export function boostedSlotMoveMessage(fromMs: number, toMs: number, problem: BoostedSlotProblem, limits: BoostedLimits, planned = false): string {
  const why = problem.code === "BOOSTED_POSTS_TOO_CLOSE"
    ? `boosted posting needs ${limits.spacingHours} hours between posts on @${problem.handle ?? "this account"}`
    : `boosted posting runs ${hourLabel(limits.windowOpen)} to ${hourLabel(limits.windowClose)} ${zoneLabel(limits.timezone).long}`;
  return `${planned ? "Your planned time was moved" : "Moved"} from ${formatBoostedInstant(fromMs, limits)} to ${formatBoostedInstant(toMs, limits)}: ${why}.`;
}
