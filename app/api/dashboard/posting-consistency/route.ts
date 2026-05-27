/**
 * GET /api/dashboard/posting-consistency
 *
 * Returns per-day published-post counts for the past 365 days, plus
 * derived consistency stats (total / current streak / longest streak).
 * Powers the GitHub-style heatmap on the dashboard.
 *
 * A "post" = one ScheduledPost row whose status transitioned to PUBLISHED
 * (or PARTIALLY_PUBLISHED). Counted per ScheduledPost — NOT per PostTarget —
 * to match the "one piece of content = one post" semantic the planner
 * uses (cross-posting to IG+TT+YT counts once).
 *
 * Date keys are local-server-time YYYY-MM-DD; the client maps to its
 * own week grid. Days with zero posts are returned as `count: 0` so the
 * client doesn't have to fill gaps.
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";

const WINDOW_DAYS = 365;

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

export async function GET(): Promise<NextResponse<ConsistencyResponse | { error: string }>> {
  const { userId, error } = await requireSession();
  if (error) return error as NextResponse<ConsistencyResponse | { error: string }>;

  const since = new Date();
  since.setDate(since.getDate() - WINDOW_DAYS + 1);
  since.setHours(0, 0, 0, 0);

  // Pick a single "post-was-published-at" timestamp per ScheduledPost so
  // the count is per-post not per-target. The earliest publishedAt across
  // its targets is the most defensible source of truth — that's when the
  // content first went live. Falls back to scheduledAt for rows whose
  // status is PUBLISHED but no target has publishedAt (legacy / manual
  // POSTED rows).
  const posts = await prisma.scheduledPost.findMany({
    where: {
      userId: userId!,
      status: { in: ["PUBLISHED", "PARTIALLY_PUBLISHED"] },
      scheduledAt: { gte: since },
    },
    select: {
      id: true,
      scheduledAt: true,
      targets: {
        select: { publishedAt: true },
      },
    },
  });

  const dayCounts = new Map<string, number>();
  for (const p of posts) {
    const candidate = p.targets
      .map((t) => t.publishedAt?.getTime())
      .filter((t): t is number => typeof t === "number")
      .reduce<number | null>((acc, n) => (acc === null || n < acc ? n : acc), null);
    const when = candidate !== null
      ? new Date(candidate)
      : p.scheduledAt;
    if (when.getTime() < since.getTime()) continue;
    const key = localDateKey(when);
    dayCounts.set(key, (dayCounts.get(key) ?? 0) + 1);
  }

  // Build the full WINDOW_DAYS series so the client just renders.
  const days: DayBucket[] = [];
  const cursor = new Date(since);
  for (let i = 0; i < WINDOW_DAYS; i++) {
    const key = localDateKey(cursor);
    days.push({ date: key, count: dayCounts.get(key) ?? 0 });
    cursor.setDate(cursor.getDate() + 1);
  }

  const totalPosts = posts.length;

  // Current streak = consecutive days ending today (or yesterday, if no
  // post today yet — don't break the streak just because the day is
  // young). Longest streak = max consecutive non-zero run in the window.
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayKey = localDateKey(today);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayKey = localDateKey(yesterday);

  let currentStreak = 0;
  // Start counting back from today (or yesterday if today is still empty).
  const startKey = (dayCounts.get(todayKey) ?? 0) > 0 ? todayKey : yesterdayKey;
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

  return NextResponse.json({
    windowDays: WINDOW_DAYS,
    days,
    totalPosts,
    currentStreak,
    longestStreak,
  });
}
