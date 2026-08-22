/**
 * Ask-agent TIME-WINDOW parsing — "what are the trending formats **this week**?"
 *
 * ─── Why this module exists (owner report, 2026-08) ─────────────────────────
 * The owner asked *"What are the trending formats this week?"* and the citation
 * cards came back reading **"trending 2mo ago"** — twice, on two different
 * sources. Owner ruling:
 *
 *   "for the research inspiration agent, if I ask for formats this week it
 *    should understand that I mean only formats this current week, it shouldnt
 *    be referencing things weeks ago or months ago. it should understand time,
 *    formats, hooks, scripts, niches, creators, etc."
 *
 * The phrase WAS already matched — by `SOFT_FRESHNESS_PATTERNS` in ./ask.ts —
 * but that list feeds `classifyAskModelTier` ONLY: it decides which model runs
 * and whether the web tool is granted. It never became a predicate on
 * retrieval, so "this week" changed the routing and left the WHERE clause
 * untouched, and the retriever happily returned a two-month-old format. This
 * module is the missing half: the phrase parsed into a real, bounded
 * `[start, end)` interval that ./ask.ts pushes into the queries.
 *
 * It is deliberately PURE — no Prisma, no network, no `Date.now()` unless the
 * caller declines to pass `now` — exactly like its sibling ./ask-intent.ts, so
 * every rule below is unit-testable without a database and a client component
 * could import it without pulling `@/lib/prisma` into the browser bundle.
 *
 * ─── TIMEZONE: the user's local week, never the server's ────────────────────
 * "This week" is a claim about the ASKER's calendar, and every timestamp we
 * filter on (`TrendVideo.postedAt`, `TrendingFormat.lastTrendingAt`) is a UTC
 * instant. Resolving the week against server/UTC midnight would silently shift
 * the boundary by up to a day — a Sunday-evening question in UTC−7 would be
 * answered from NEXT week. The repo already faces this exact problem and has
 * already ruled on it: `POST /api/posts/ensure-daily` takes `today` +
 * `tzOffsetMinutes` from the CLIENT because `scheduledAt` is a UTC instant
 * displayed locally (see lib/posts/ensure-daily-rows.ts#localDayWindowUtc).
 * This module follows that precedent verbatim, including its offset
 * convention:
 *
 *   `tzOffsetMinutes` is the browser's `new Date().getTimezoneOffset()` —
 *   local = UTC − offset, so a local wall-clock time T maps to UTC = T + offset
 *   (EST → 300).
 *
 * A caller that supplies no offset gets offset 0, i.e. UTC. That is a real,
 * declared fallback (an API client that predates the field), NOT a silent
 * default: {@link AskTimeWindow.tzOffsetMinutes} records what was used.
 *
 * ─── WEEK STARTS MONDAY ─────────────────────────────────────────────────────
 * The repo carries two week conventions and they answer different questions:
 *   - lib/calendar-grid.ts pins `WEEK_STARTS_ON = 0` (Sunday) — that is a
 *     CALENDAR PICKER's rendering grid, chosen to match its "Sun, Mon, …"
 *     column headers.
 *   - lib/community/weekly-goals.ts#weekStartUtc walks back to MONDAY — that is
 *     the repo's BUSINESS/reporting week, the period a goal is measured over.
 * "What is trending this week" is a reporting question, not a grid, so it takes
 * the Monday convention (which is also ISO-8601). Stated out loud because the
 * two are one day apart and a silent pick would be unauditable.
 */

/** Milliseconds in one day. */
const DAY_MS = 86_400_000;

/**
 * Which time expression the question used. `"vague"` covers the soft cues
 * ("recently", "right now", "latest") that name no boundary of their own —
 * see {@link VAGUE_RECENCY_DAYS}.
 */
export type AskTimeWindowKind =
  | "today"
  | "yesterday"
  | "this-week"
  | "last-week"
  | "this-month"
  | "last-month"
  | "this-year"
  | "last-year"
  | "last-n-days"
  | "vague";

/** A resolved, bounded time window: the half-open UTC interval `[start, end)`. */
export interface AskTimeWindow {
  readonly kind: AskTimeWindowKind;
  /** Human phrasing for the scope note / UI — "this week", "the last 7 days". */
  readonly label: string;
  /** UTC instant the window opens (inclusive). */
  readonly start: Date;
  /** UTC instant the window closes (EXCLUSIVE). */
  readonly end: Date;
  /**
   * True for a soft cue ("recently", "right now", "latest") that named no
   * boundary — the window is this module's interpretation, not the user's
   * literal request. Consumers may phrase the answer more loosely for these
   * ("nothing recent" reads better than "nothing between X and Y").
   */
  readonly vague: boolean;
  /** The offset the boundaries were resolved against — 0 means UTC. */
  readonly tzOffsetMinutes: number;
}

/**
 * The result of looking for a time expression: either the question stated one
 * (and it resolved) or it did not.
 *
 * A DISCRIMINATED UNION rather than `AskTimeWindow | null` on purpose: "no
 * window stated" is a first-class outcome the retrieval layer must handle
 * distinctly (it means *do not narrow anything*), and a bare null invites a
 * caller to conflate it with "window resolved to nothing".
 */
export type AskTimeWindowResolution =
  | { readonly stated: false; readonly window: null }
  | { readonly stated: true; readonly window: AskTimeWindow };

/** The singleton "the question named no time at all" answer. */
export const ASK_TIME_WINDOW_NONE: AskTimeWindowResolution = {
  stated: false,
  window: null,
};

/**
 * How far back a VAGUE cue ("recently", "right now", "latest", "currently")
 * reaches.
 *
 * 30 days, matching the public Inspiration page's own "Month" recency chip
 * (components/inspiration/TrendingFormatsSection.tsx#WINDOW_DAYS) so the agent
 * and the page mean the same thing by "recent". Deliberately generous: a soft
 * cue is a mood, not a boundary, and over-narrowing one is the SAME defect as
 * the bug this module fixes, just mirrored — see this file's header. An
 * explicit "this week" is never widened to this; only cues that named nothing.
 */
export const VAGUE_RECENCY_DAYS = 30;

/** Cap on `last N days/weeks/months` so a joke number can't produce Infinity. */
const MAX_RELATIVE_UNITS = 3650;

/**
 * Local wall-clock calendar parts of a UTC instant, under a browser-style
 * offset (local = UTC − offset).
 */
interface LocalParts {
  readonly year: number;
  /** 0-11, matching `Date.UTC`. */
  readonly month: number;
  readonly day: number;
  /** 0 = Sunday … 6 = Saturday. */
  readonly weekday: number;
}

function localParts(now: Date, tzOffsetMinutes: number): LocalParts {
  const shifted = new Date(now.getTime() - tzOffsetMinutes * 60_000);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(),
    day: shifted.getUTCDate(),
    weekday: shifted.getUTCDay(),
  };
}

/**
 * The UTC instant of local midnight starting the given local calendar day.
 * Local T → UTC T + offset, the same mapping lib/posts/ensure-daily-rows.ts
 * uses. Day/month components out of range roll over exactly as `Date.UTC`
 * does, which is what makes "yesterday"/"last month" arithmetic safe across
 * boundaries without a calendar library.
 */
function localMidnightUtc(
  parts: { year: number; month: number; day: number },
  tzOffsetMinutes: number,
): Date {
  return new Date(
    Date.UTC(parts.year, parts.month, parts.day) + tzOffsetMinutes * 60_000,
  );
}

/**
 * MONDAY-based day index of a JS weekday (0 = Sunday). Monday → 0 … Sunday → 6.
 * See the header for why Monday and not Sunday.
 */
function daysFromMonday(weekday: number): number {
  return weekday === 0 ? 6 : weekday - 1;
}

/**
 * Patterns matched against the RAW question, in order — first match wins, so
 * the list is ordered MOST SPECIFIC FIRST. "last week" must be tested before
 * any bare "week" rule, and the explicit spans must all be tested before the
 * vague cues, or "the latest formats this week" would resolve to the 30-day
 * vague window instead of the week the user actually named.
 *
 * Each entry returns the resolved window from the caller's local "today".
 */
interface WindowRule {
  readonly re: RegExp;
  readonly build: (
    ctx: { today: LocalParts; tzOffsetMinutes: number },
    match: RegExpExecArray,
  ) => AskTimeWindow;
}

/** Build a window from a local-day span: `[dayOffsetStart, dayOffsetEnd)`. */
function daySpan(
  kind: AskTimeWindowKind,
  label: string,
  ctx: { today: LocalParts; tzOffsetMinutes: number },
  startDayDelta: number,
  endDayDelta: number,
  vague = false,
): AskTimeWindow {
  const { today, tzOffsetMinutes } = ctx;
  return {
    kind,
    label,
    start: localMidnightUtc(
      { year: today.year, month: today.month, day: today.day + startDayDelta },
      tzOffsetMinutes,
    ),
    end: localMidnightUtc(
      { year: today.year, month: today.month, day: today.day + endDayDelta },
      tzOffsetMinutes,
    ),
    vague,
    tzOffsetMinutes,
  };
}

/** Build a window from a local-MONTH span: `[monthDelta, monthDelta + 1)`. */
function monthSpan(
  kind: AskTimeWindowKind,
  label: string,
  ctx: { today: LocalParts; tzOffsetMinutes: number },
  monthDelta: number,
): AskTimeWindow {
  const { today, tzOffsetMinutes } = ctx;
  return {
    kind,
    label,
    start: localMidnightUtc(
      { year: today.year, month: today.month + monthDelta, day: 1 },
      tzOffsetMinutes,
    ),
    end: localMidnightUtc(
      { year: today.year, month: today.month + monthDelta + 1, day: 1 },
      tzOffsetMinutes,
    ),
    vague: false,
    tzOffsetMinutes,
  };
}

/** Build a window from a local-YEAR span. */
function yearSpan(
  kind: AskTimeWindowKind,
  label: string,
  ctx: { today: LocalParts; tzOffsetMinutes: number },
  yearDelta: number,
): AskTimeWindow {
  const { today, tzOffsetMinutes } = ctx;
  return {
    kind,
    label,
    start: localMidnightUtc(
      { year: today.year + yearDelta, month: 0, day: 1 },
      tzOffsetMinutes,
    ),
    end: localMidnightUtc(
      { year: today.year + yearDelta + 1, month: 0, day: 1 },
      tzOffsetMinutes,
    ),
    vague: false,
    tzOffsetMinutes,
  };
}

/** Trailing N whole local days ENDING WITH TODAY (so "last 7 days" is 7 days,
 *  today included) — not a rolling `now − N×24h`, which would slice today in
 *  half and make the same question answer differently hour to hour. */
function trailingDays(
  label: string,
  ctx: { today: LocalParts; tzOffsetMinutes: number },
  days: number,
  vague = false,
): AskTimeWindow {
  return daySpan(
    vague ? "vague" : "last-n-days",
    label,
    ctx,
    -(days - 1),
    1,
    vague,
  );
}

const WINDOW_RULES: readonly WindowRule[] = [
  // ─── Explicit calendar spans ────────────────────────────────────────────
  {
    re: /\b(?:the\s+)?(?:last|previous|past)\s+week\b/i,
    build: (ctx) => {
      const back = daysFromMonday(ctx.today.weekday);
      return daySpan("last-week", "last week", ctx, -back - 7, -back);
    },
  },
  {
    re: /\bthis\s+week\b|\bthis\s+current\s+week\b|\bcurrent\s+week\b/i,
    build: (ctx) => {
      const back = daysFromMonday(ctx.today.weekday);
      return daySpan("this-week", "this week", ctx, -back, -back + 7);
    },
  },
  {
    re: /\b(?:the\s+)?(?:last|previous|past)\s+month\b/i,
    build: (ctx) => monthSpan("last-month", "last month", ctx, -1),
  },
  {
    re: /\bthis\s+month\b|\bcurrent\s+month\b/i,
    build: (ctx) => monthSpan("this-month", "this month", ctx, 0),
  },
  {
    re: /\b(?:the\s+)?(?:last|previous|past)\s+year\b/i,
    build: (ctx) => yearSpan("last-year", "last year", ctx, -1),
  },
  {
    re: /\bthis\s+year\b|\bcurrent\s+year\b/i,
    build: (ctx) => yearSpan("this-year", "this year", ctx, 0),
  },
  {
    re: /\byesterday\b/i,
    build: (ctx) => daySpan("yesterday", "yesterday", ctx, -1, 0),
  },
  {
    re: /\btoday\b|\bthis\s+morning\b|\bin\s+the\s+last\s+24\s*(?:h|hrs?|hours?)\b/i,
    build: (ctx) => daySpan("today", "today", ctx, 0, 1),
  },
  // ─── Explicit relative spans — "last 3 days" / "past 2 weeks" ───────────
  {
    re: /\b(?:in\s+the\s+|over\s+the\s+|the\s+)?(?:last|past|previous)\s+(\d{1,4})\s*(day|days|week|weeks|month|months)\b/i,
    build: (ctx, match) => {
      const n = Math.min(Math.max(Number(match[1]), 1), MAX_RELATIVE_UNITS);
      const unit = match[2]!.toLowerCase();
      const days = unit.startsWith("week")
        ? n * 7
        : unit.startsWith("month")
          ? n * 30
          : n;
      const noun = unit.startsWith("week")
        ? `${n} week${n === 1 ? "" : "s"}`
        : unit.startsWith("month")
          ? `${n} month${n === 1 ? "" : "s"}`
          : `${n} day${n === 1 ? "" : "s"}`;
      return trailingDays(`the last ${noun}`, ctx, days);
    },
  },
  // ─── VAGUE cues — no boundary named, so this module picks one ───────────
  // Kept LAST so any explicit span above wins over a soft cue in the same
  // sentence ("the latest formats this week" is a question about this week).
  {
    re: /\brecent(ly)?\b|\bright\s+now\b|\blatest\b|\bcurrent(ly)?\b|\bnowadays\b|\bthese\s+days\b|\bat\s+the\s+moment\b|\blately\b/i,
    build: (ctx) =>
      trailingDays("recently", ctx, VAGUE_RECENCY_DAYS, true),
  },
];

/**
 * Parse a time window out of a free-form Ask question.
 *
 * Returns {@link ASK_TIME_WINDOW_NONE} when the question named no time at all
 * — the load-bearing case, because a question with no time cue MUST retrieve
 * exactly as it does today. Silently narrowing an untimed question would be
 * this module's own bug, mirrored.
 *
 * @param question raw question text.
 * @param options.now the instant to resolve "today" against (injectable so
 *   tests never depend on the wall clock).
 * @param options.tzOffsetMinutes browser `getTimezoneOffset()` — see the
 *   header. Omitted → 0 (UTC), recorded on the returned window.
 */
export function parseAskTimeWindow(
  question: string,
  options: { now?: Date; tzOffsetMinutes?: number } = {},
): AskTimeWindowResolution {
  const now = options.now ?? new Date();
  if (!Number.isFinite(now.getTime())) return ASK_TIME_WINDOW_NONE;
  const tzOffsetMinutes = normalizeTzOffset(options.tzOffsetMinutes);
  const today = localParts(now, tzOffsetMinutes);
  const ctx = { today, tzOffsetMinutes };

  for (const rule of WINDOW_RULES) {
    // Every pattern is non-global, so `exec` carries no `lastIndex` state
    // between calls and the shared literals below are safe to reuse.
    const match = rule.re.exec(question);
    if (!match) continue;
    return { stated: true, window: rule.build(ctx, match) };
  }
  return ASK_TIME_WINDOW_NONE;
}

/**
 * Clamp a supplied offset to the real-world range (UTC−14..UTC+14, i.e.
 * `getTimezoneOffset()` ∈ [−840, 840]) and reject non-finite values. Mirrors
 * the bound `POST /api/posts/ensure-daily` validates against; a malformed
 * offset must degrade to UTC, never produce a NaN boundary that would make
 * every comparison false and empty the corpus.
 */
function normalizeTzOffset(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.max(-840, Math.min(840, Math.trunc(value)));
}

/**
 * Whether an instant falls inside a resolved window. Half-open `[start, end)`
 * so adjacent windows never both claim the same millisecond. A null/undefined
 * instant is NOT in any window — an item with no date cannot be evidence for a
 * dated claim.
 */
export function isWithinAskTimeWindow(
  instant: Date | string | null | undefined,
  window: AskTimeWindow,
): boolean {
  if (instant == null) return false;
  const ms = instant instanceof Date ? instant.getTime() : Date.parse(instant);
  if (!Number.isFinite(ms)) return false;
  return ms >= window.start.getTime() && ms < window.end.getTime();
}

/**
 * The plain-language window declaration threaded into the RAG prompt's scope
 * note and rendered on the citation cards.
 */
export function describeAskTimeWindow(window: AskTimeWindow): string {
  return `${window.label} (${window.start.toISOString().slice(0, 10)} to ${new Date(
    window.end.getTime() - 1,
  )
    .toISOString()
    .slice(0, 10)})`;
}
