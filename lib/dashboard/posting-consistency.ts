/**
 * Pure aggregation for GET /api/dashboard/posting-consistency's heatmap.
 * Extracted out of `app/api/dashboard/posting-consistency/route.ts` — a
 * `route.ts` may only export HTTP verb handlers + segment config (Next's
 * generated `.next/dev/types` type-guard enforces this; see
 * `app/__tests__/page-module-export-surface.test.ts`) — so this lives here
 * and is imported back into the route and
 * `app/api/dashboard/__tests__/posting-consistency.test.ts`.
 *
 * Counting semantics (user-requested):
 *   - Active day = a day with ≥1 PlatformPost across any platform.
 *   - Per-day count = number of DISTINCT platforms that fired that day.
 *     Cross-posting one piece of content to IG + TikTok + YouTube
 *     bumps the cell to "3"; posting twice to Instagram on the same
 *     day still counts as 1 for Instagram (so 1 total, not 2).
 *   - Streaks (current / longest) are measured in distinct days — any
 *     active day extends the streak by exactly 1, no matter how many
 *     platforms fired.
 *   - totalPosts = Σ per-day platform counts across the window. This
 *     is the "platform-day" count, not the raw PlatformPost row count —
 *     so multi-posting to the same platform on the same day doesn't
 *     inflate the stat.
 */

/** Default aggregation window (days) when the route's caller passes none. */
export const WINDOW_DAYS = 365;

export interface DayBucket {
  readonly date: string; // YYYY-MM-DD
  readonly count: number;
}

export interface ConsistencyResponse {
  readonly windowDays: number;
  readonly days: ReadonlyArray<DayBucket>;
  readonly totalPosts: number;
  readonly currentStreak: number;
  readonly longestStreak: number;
}

function localDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Pure aggregation, exported for tests.
 *
 * Takes the raw PlatformPost rows (just the two fields we need) plus
 * the window boundaries and returns the heatmap payload. Keeping this
 * separate from the route handler lets us unit-test the counting and
 * streak logic without spinning up a database.
 */
export interface PlatformPostRow {
  readonly postedAt: Date;
  readonly platform: string;
}

export function buildConsistencyResponse(
  rows: ReadonlyArray<PlatformPostRow>,
  since: Date,
  now: Date,
  windowDays: number = WINDOW_DAYS,
): ConsistencyResponse {
  // Map<dateKey, Set<platform>> — Set dedupes multiple posts on the
  // same platform on the same day. Cardinality of the Set = the
  // per-day count we surface to the client.
  const dayPlatforms = new Map<string, Set<string>>();
  for (const row of rows) {
    if (row.postedAt.getTime() < since.getTime()) continue;
    const key = localDateKey(row.postedAt);
    const existing = dayPlatforms.get(key);
    if (existing) {
      existing.add(row.platform);
    } else {
      dayPlatforms.set(key, new Set<string>([row.platform]));
    }
  }

  // Build the full window so the client doesn't have to fill gaps.
  const days: DayBucket[] = [];
  const cursor = new Date(since);
  for (let i = 0; i < windowDays; i++) {
    const key = localDateKey(cursor);
    const set = dayPlatforms.get(key);
    days.push({ date: key, count: set ? set.size : 0 });
    cursor.setDate(cursor.getDate() + 1);
  }

  // totalPosts = Σ distinct (day, platform) tuples in the window.
  let totalPosts = 0;
  for (const set of dayPlatforms.values()) totalPosts += set.size;

  // Streaks operate on "was there any post this day" — boolean per
  // day, not weighted by platform count. Current streak counts back
  // from today; if today has nothing yet we anchor on yesterday so
  // the streak doesn't visually reset just because the day is young.
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const todayKey = localDateKey(today);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayKey = localDateKey(yesterday);

  let currentStreak = 0;
  const startKey = dayPlatforms.has(todayKey) ? todayKey : yesterdayKey;
  const startIdx = days.findIndex((d) => d.date === startKey);
  if (startIdx !== -1) {
    for (let i = startIdx; i >= 0; i--) {
      if (days[i].count > 0) currentStreak++;
      else break;
    }
  }

  let longestStreak = 0;
  let run = 0;
  for (const d of days) {
    if (d.count > 0) {
      run++;
      if (run > longestStreak) longestStreak = run;
    } else {
      run = 0;
    }
  }

  return {
    windowDays,
    days,
    totalPosts,
    currentStreak,
    longestStreak,
  };
}
