/**
 * GET /api/dashboard/posting-consistency
 *
 * Returns per-day post counts for the trailing window, plus derived
 * consistency stats (total / current streak / longest streak). Powers
 * the GitHub-style heatmap on the dashboard.
 *
 * Source of truth: PlatformPost — every row is one post that went live
 * on a connected account, regardless of whether RippleUGC scheduled it
 * or the creator posted manually outside the app and we synced it back
 * via the platform's feed API. We join through ConnectedAccount.userId
 * to filter to the current user.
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
 *
 * Date keys are local-server-time YYYY-MM-DD; the client maps to its
 * own week grid. Days with zero posts are returned as `count: 0` so the
 * client doesn't have to fill gaps.
 *
 * `?days=` (optional, additive): the heatmap's week-column count now grows
 * to fill wide viewports (owner: "the entire row is fully filled out"), which
 * on 1440px+/1920px+ cards needs MORE than 365 days of history to avoid
 * padding the extra columns with empty zero-state cells. The client measures
 * its own width and re-requests a wider window only when the fitted column
 * count needs it — omitted (the common case) is byte-identical to the
 * pre-widening 365-day response. Bounded to [WINDOW_DAYS, MAX_WINDOW_DAYS]:
 * missing/non-numeric/out-of-range values all fall back to the 365-day
 * default (`.catch`, same pattern as the `window` param below) rather than
 * clamping to the nearer bound — legitimate callers (the heatmap itself)
 * only ever request a value already inside the range.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { resolveActingUserId } from "@/lib/community";
import { scopeRowAdmission } from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";

const WINDOW_DAYS = 365;
/** Hard ceiling on a widened window — ~2 years, keeps the query bounded. */
const MAX_WINDOW_DAYS = 730;
const daysSchema = z.coerce
  .number()
  .int()
  .min(WINDOW_DAYS)
  .max(MAX_WINDOW_DAYS)
  .catch(WINDOW_DAYS);

interface DayBucket {
  readonly date: string; // YYYY-MM-DD
  readonly count: number;
}

interface ConsistencyResponse {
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

export async function GET(
  req?: NextRequest,
): Promise<NextResponse<ConsistencyResponse | { error: string }>> {
  const {
    actingUserId: userId,
    scopeOrgId,
    impersonating,
    error,
  } = await resolveActingUserId();
  if (error) return error as NextResponse<ConsistencyResponse | { error: string }>;

  // `req` is optional (not `?req: NextRequest` — a bare no-arg `GET()` call,
  // e.g. from existing unit tests, must keep working byte-identically) so
  // the widened-window param is read defensively.
  const windowDays = daysSchema.parse(req?.nextUrl?.searchParams.get("days"));

  const since = new Date();
  since.setDate(since.getDate() - windowDays + 1);
  since.setHours(0, 0, 0, 0);

  // Pull every PlatformPost on any of the user's connected accounts in
  // the window. PlatformPost.postedAt is the authoritative "when did
  // this go live on the platform" timestamp — same field used for the
  // dashboard's Recent Activity feed and the Views chart, so the
  // heatmap stays consistent with the rest of the page.
  // `connectedAccount.campaignId` is selected so impersonation scoping (below)
  // can reconcile each post's campaign against the bound org.
  const rows = await prisma.platformPost.findMany({
    where: {
      postedAt: { gte: since },
      connectedAccount: { userId: userId! },
    },
    select: {
      postedAt: true,
      platform: true,
      connectedAccount: { select: { campaignId: true } },
    },
  });

  // Impersonation scope (TENANT-BOUND): under "View as" the heatmap must count
  // ONLY posts whose CAMPAIGN is owned by the bound org (`scopeOrgId`) — a leader
  // viewing member M must never see M's other-brand posting cadence.
  //
  // Posts on a campaignless account follow the SHARED rule
  // (`scopeRowAdmission`): admitted under a COMMUNITY scope, denied under a
  // BRAND one. Dropping them outright is why the impersonated heatmap counted
  // 121 posts and a 17-day best streak where the creator's own showed 253 and 23
  // (owner, 2026-08-24). No-op / byte-identical when not impersonating.
  const admission = impersonating
    ? await scopeRowAdmission(
        scopeOrgId!,
        rows.map((r) => r.connectedAccount.campaignId),
      )
    : null;
  const scopedRows = admission
    ? rows.filter((r) => admission.admits(r.connectedAccount.campaignId))
    : rows;

  const response = buildConsistencyResponse(
    scopedRows.map((r) => ({ postedAt: r.postedAt, platform: r.platform })),
    since,
    new Date(),
    windowDays,
  );

  // Cache the response per-user for 5 minutes. The heatmap polls every 5 min
  // from the dashboard, so this collapses 12 round-trips/hour/session into
  // 1 actual scan/hour/user. `private` keeps it per-user (cookie-keyed).
  // `stale-while-revalidate=60` lets the next request serve the cached body
  // immediately while a background fetch refreshes.
  return NextResponse.json(response, {
    headers: {
      "Cache-Control": "private, max-age=300, stale-while-revalidate=60",
    },
  });
}
