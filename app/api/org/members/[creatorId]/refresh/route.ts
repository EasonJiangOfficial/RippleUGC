/**
 * POST /api/org/members/[creatorId]/refresh?orgKind=community
 *   200 { matched, matchJobId?, synced, accounts, refreshedAt, remainingToday }
 *   429 { error, retryAfterSec, remainingToday }
 * GET  /api/org/members/[creatorId]/refresh?orgKind=community
 *   200 { remainingToday, lastRefreshedAt }
 * GET  /api/org/members/[creatorId]/refresh?orgKind=community&match=<matchJobId>
 *   200 { match: "pending" | "done" | "failed" }   404 not on the roster / not this student's job
 *
 * MATCHING: the POST waits up to 8 s for the match job it enqueued (it was 45 s;
 * since #1928 the page polls, so a long inline wait only held a function
 * instance and its provisioned memory — Vercel cost pass 2026-11-16). When that
 * job is still running, the body says `matched: false` with its `matchJobId`,
 * and the page polls the `?match=` read until it settles, then reads the videos
 * again (owner, 2026-11-16: "when I reload it doesnt autoatmically match the
 * vids for some reason instantly, it should do that, I shouldnt have to
 * refresh"). No job (the enqueue failed) is `matched: true`: nothing to wait for.
 *
 * A community coach refreshes ONE student's posts and views across every
 * account the student has (login and tracking-only), within the organization refresh window. Owner, 2026-11-05: "It
 * should just refresh all of the videos across all of the accounts attached to
 * that student. As if I were logged in as Eason and refreshed my own". It runs
 * the creator's own refresh loop (lib/refresh/creator-accounts.ts, shared with
 * POST /api/dashboard); tracking-only rows go through the public-feed tick's
 * per-account step (same eligibility, hourly gate, provider budgets).
 *
 * QUOTA: per STUDENT, shared by every coach of every community the student is
 * in, and NOT the student's own plan pool (a student with no refreshes of
 * their own must not block the coach). Two Redis windows, both
 * fail closed (no Redis, no refresh): 5 per rolling 24 hours and at least 10
 * minutes between two refreshes of the same student. The 10-minute window is
 * claimed first, so a refused 10-minute claim never burns a daily slot. Both
 * are claimed BEFORE the sync. A student with no live account spends nothing.
 * An admin (adminRole ADMIN) bypasses both, as on every other refresh.
 *
 * Order: `requireOrgMemberGate` (400 orgKind, 401, 403 staff seat / wrong org
 * kind / not a member), `guardAdminImpersonation` (403
 * under "View as"; the middleware 403s this POST too), a brand org 403, the
 * student re-read on the roster (404), then the quota. In-request, like
 * /api/community/refresh. SILENT: nothing is sent to the student.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireOrgMemberGate } from "@/lib/org/post-detail";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { checkRateLimit, peekRateLimit, sharedRedis } from "@/lib/rate-limit";
import { rosterUserWhere } from "@/lib/org/member-deal-edit";
import { studentAccountWhere } from "@/lib/org/member-account-edit";
import { refreshCreatorAccounts } from "@/lib/refresh/creator-accounts";
import { createManualRefreshContext } from "@/lib/sync/manual-account-refresh";
import { awaitMatchJobs, matchJobState } from "@/lib/matching/after-refresh";
import { getSiteSettings } from "@/lib/site-settings";

export const maxDuration = 300;

const COACH_REFRESHES_PER_DAY = 5;
const COACH_REFRESH_DAY_SEC = 24 * 60 * 60;
const COACH_REFRESH_SPACING_SEC = 10 * 60;

// Per STUDENT, across every coach and every community: a student in two
// communities still gets 5 a day, not 10.
const dayKey = (creatorId: string) => `coach-refresh:${creatorId}`;
const spacingKey = (creatorId: string) => `coach-refresh-spacing:${creatorId}`;
const DAY = { maxRequests: COACH_REFRESHES_PER_DAY, windowSec: COACH_REFRESH_DAY_SEC, failClosed: true };
const SPACING = { maxRequests: 1, windowSec: COACH_REFRESH_SPACING_SEC, failClosed: true };

type Params = { params: Promise<{ creatorId: string }> };

async function coachGate(req: NextRequest, creatorId: string) {
  const gated = await requireOrgMemberGate(req, creatorId, { allowSelf: true });
  if (gated.error) return { error: gated.error } as const;
  if (gated.gate.orgKind !== "COMMUNITY") {
    return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) } as const;
  }
  return { gate: gated.gate } as const;
}

async function isAdmin(userId: string): Promise<boolean> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { adminRole: true } });
  return user?.adminRole === "ADMIN";
}

/** Read-only: refreshes left in the rolling day. Fails closed to 0. */
async function remainingToday(creatorId: string): Promise<number> {
  return (await peekRateLimit(dayKey(creatorId), DAY)).remaining;
}

/** The newest claim in the rolling day, or null (also on a Redis error). */
async function lastRefreshedAt(creatorId: string): Promise<string | null> {
  try {
    const newest = await sharedRedis().zrange(`rl:${dayKey(creatorId)}`, -1, -1, "WITHSCORES");
    const ms = Number(newest[1]);
    return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
  } catch {
    return null;
  }
}

export async function GET(req: NextRequest, { params }: Params) {
  const { creatorId } = await params;
  const gated = await coachGate(req, creatorId);
  if (gated.error) return gated.error;
  const { gate } = gated;
  const matchJobId = req.nextUrl.searchParams.get("match");
  if (matchJobId !== null) {
    // The POST's own roster check: a student who left stops answering.
    const onRoster = await prisma.user.findFirst({
      where: { id: creatorId, ...rosterUserWhere(gate) },
      select: { id: true },
    });
    const match = onRoster ? await matchJobState(matchJobId, creatorId) : null;
    if (!match) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json({ match });
  }
  if (await isAdmin(gate.userId)) {
    return NextResponse.json({
      remainingToday: COACH_REFRESHES_PER_DAY,
      lastRefreshedAt: await lastRefreshedAt(creatorId),
    });
  }
  const [remaining, last] = await Promise.all([
    remainingToday(creatorId),
    lastRefreshedAt(creatorId),
  ]);
  return NextResponse.json({ remainingToday: remaining, lastRefreshedAt: last });
}

export async function POST(req: NextRequest, { params }: Params) {
  const startedAt = Date.now();
  const { creatorId } = await params;
  const gated = await coachGate(req, creatorId);
  if (gated.error) return gated.error;

  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const { gate } = gated;
  const onRoster = await prisma.user.findFirst({
    where: { id: creatorId, ...rosterUserWhere(gate) },
    select: { id: true },
  });
  if (!onRoster) {
    return NextResponse.json({ error: "Creator is not a member of your community" }, { status: 404 });
  }

  const admin = await isAdmin(gate.userId);
  const accountWhere = studentAccountWhere(creatorId);
  // Nothing to read: no slot is spent.
  if ((await prisma.connectedAccount.count({ where: accountWhere })) === 0) {
    return NextResponse.json({
      matched: true,
      synced: 0,
      accounts: 0,
      refreshedAt: new Date().toISOString(),
      remainingToday: admin ? COACH_REFRESHES_PER_DAY : await remainingToday(creatorId),
    });
  }

  let remaining = COACH_REFRESHES_PER_DAY;
  if (!admin) {
    // Spacing first: a refused spacing claim must not burn a daily slot.
    const spacing = await checkRateLimit(spacingKey(creatorId), SPACING);
    if (!spacing.allowed) {
      return NextResponse.json(
        {
          error: "This student was refreshed a moment ago. Try again in a few minutes.",
          retryAfterSec: spacing.retryAfterSec,
          remainingToday: await remainingToday(creatorId),
        },
        { status: 429, headers: { "Retry-After": String(spacing.retryAfterSec) } },
      );
    }
    const day = await checkRateLimit(dayKey(creatorId), DAY);
    if (!day.allowed) {
      return NextResponse.json(
        {
          error: `Daily refresh limit reached for this student (${COACH_REFRESHES_PER_DAY}/${COACH_REFRESHES_PER_DAY}).`,
          retryAfterSec: day.retryAfterSec,
          remainingToday: 0,
        },
        { status: 429, headers: { "Retry-After": String(day.retryAfterSec) } },
      );
    }
    remaining = day.remaining;
  }

  const orgRefreshAt = new Date();
  const settings = await getSiteSettings();
  const result = await refreshCreatorAccounts(creatorId, {
    manualContext: createManualRefreshContext(),
    viewFreezeDays: settings.viewFreezeDays,
    orgRefreshAt,
    tier: "interactive",
    accountWhere,
    includeTrackingOnly: true,
    label: "coach-refresh",
  });
  const matchResult = result.matchJobId
    ? await awaitMatchJobs([result.matchJobId], { timeoutMs: 8_000, deadline: startedAt + 270_000 })
    : null;
  // No job (the enqueue failed): nothing to wait for, so the page must not wait.
  const matched = matchResult === null || (matchResult.pending === 0 && matchResult.failed === 0);
  console.info(
    `[coach-refresh] org=${gate.orgId} coach=${gate.userId} creator=${creatorId} accounts=${result.accounts} synced=${result.synced}`,
  );
  return NextResponse.json({
    matched,
    ...(matched ? {} : { matchJobId: result.matchJobId }),
    synced: result.synced,
    accounts: result.accounts,
    refreshedAt: new Date().toISOString(),
    remainingToday: remaining,
  });
}
