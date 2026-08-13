/**
 * Daily creator-trend evaluation (cron 05:30 UTC — registered in
 * worker/index.ts with the safeWithCronLock + heartbeat pattern).
 *
 * For every BRAND-role org (covers brands AND communities — a community is a
 * `User(role: BRAND, orgType: COMMUNITY)`, R6), this:
 *   1. loads the org's creators (BrandMembership),
 *   2. runs ONE windowed PlatformPost scan over their connected accounts
 *      (mirroring the single-scan accumulator style of
 *      `aggregateCreatorsHealth`) plus one lifetime groupBy,
 *   3. evaluates the pure trend catalog per creator,
 *   4. persists via the cooldown-aware planner (skip / re-fire /
 *      inverse-pair auto-dismiss, R9).
 *
 * Lenses — both come from the SHARED builder `orgCanonicalAccountWhere`
 * (lib/brand/member-visibility.ts), the same one lib/brand/overview.ts and
 * lib/brand-view-stats.ts use, so this worker can never drift away from the
 * numbers the dashboards show. The module is type-only + Prisma-input pure;
 * it pulls in no Next.js app code (worker runs standalone on Railway).
 *  - BRAND org → posts on accounts attached to the org's OWN campaigns only
 *    (`campaign.brandId === org.id`, the #244 cross-brand leak guard) and
 *    `markedIrrelevantAt: null` (disowned posts drop out of brand stats).
 *    Deliberately the CANONICAL (narrow) lens, NOT the wider display lens the
 *    creator-detail page uses: an alert email/Discord ping is an outbound
 *    action, so it stays pinned to content the brand actually commissioned.
 *  - COMMUNITY org → ALL member live-account content, no campaign scope, and
 *    MONEY-FREE: the select below carries views/likes/comments/postedAt only
 *    — never a pay-snapshot column. (The same lean select serves both lenses.)
 *    An account with NO campaign is a normal live connect, not an orphan, so
 *    it is in scope here exactly as it is on the community detail page.
 *
 * Fail-soft: a creator-level evaluation error or an org-level query error
 * never blocks the remaining creators/orgs — errors are counted, logged, and
 * org failures are filed as SystemAlerts under `cron/creator-trend-alerts`.
 *
 * Idempotency invariant: UTC start-of-day windows + composite-unique upsert +
 * cooldown-skip ⇒ re-running within the same UTC day is a no-op after the
 * first run.
 */
import { prisma } from "@/lib/prisma";
import { orgCanonicalAccountWhere } from "@/lib/brand/member-visibility";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import { enqueueEmail, normaliseEmail } from "@/lib/email/outbox";
import { buildCreatorTrendDigestEmail } from "@/lib/email/creator-trend-digest";
import {
  computeCreatorAggregates,
  evaluateCreatorTrends,
  utcDaysAgo,
} from "@/lib/alerts/creator-trends/evaluate";
import {
  executeTrendWritePlan,
  planWrites,
  type ExistingTrendAlertRow,
} from "@/lib/alerts/creator-trends/persist";
import { autoPingTrendWins } from "@/lib/alerts/creator-trends/discord-auto-ping";
import type {
  CandidateAlert,
  TrendPostInput,
} from "@/lib/alerts/creator-trends/types";

/**
 * Scan horizon: the deepest window is the consistency baseline
 * (`utcDaysAgo(34) <= postedAt < utcDaysAgo(6)` — 4 full weeks before the
 * recent 7d window), so one ≥ utcDaysAgo(34) scan feeds every rule.
 */
const SCAN_DAYS_AGO = 34;

export interface TrendRunSummary {
  orgs: number;
  creators: number;
  upserted: number;
  autoDismissed: number;
  skippedInCooldown: number;
  errors: number;
}

interface OrgRow {
  id: string;
  orgType: string;
  email: string | null;
  name: string | null;
  emailOnCreatorAlerts: boolean;
}

/**
 * Digest the run's FIRED alerts to the WHOLE org team, with per-recipient
 * opt-outs:
 *   - the org account email itself, when `User.emailOnCreatorAlerts` is on;
 *   - every BrandTeamMember's user email whose MEMBERSHIP row has
 *     `emailOnCreatorAlerts` on (per-org: the same user can opt in on one
 *     org and out on another). Covers brands AND communities — the model is
 *     keyed on brandId, which is the community id for COMMUNITY orgs.
 *
 * One outbox enqueue per recipient with messageKey
 * `creator-trend-digest:{orgId}:{date}:{normalised email}` so each recipient
 * dedupes independently per UTC day. Recipients are deduped on the
 * normalised email (a team member sharing the org address gets one copy).
 *
 * Fail-soft at TWO levels: callers fire-and-forget the whole digest with a
 * logged error, and one recipient's enqueue failure never blocks the
 * remaining recipients.
 */
async function sendOrgDigest(
  org: OrgRow,
  fired: Awaited<ReturnType<typeof executeTrendWritePlan>>["fired"],
  now: Date,
): Promise<void> {
  if (fired.length === 0) return;

  // Recipient fan-out — org account first, then opted-in team members.
  // The where clause pins BOTH the org (no cross-org leakage) and the
  // per-membership toggle, so opted-out members never load at all.
  const teamMembers = await prisma.brandTeamMember.findMany({
    where: { brandId: org.id, emailOnCreatorAlerts: true },
    select: { user: { select: { email: true } } },
  });
  const recipients: string[] = [];
  const seen = new Set<string>();
  const addRecipient = (email: string | null) => {
    if (!email) return;
    const key = normaliseEmail(email);
    if (seen.has(key)) return;
    seen.add(key);
    recipients.push(email);
  };
  if (org.emailOnCreatorAlerts) addRecipient(org.email);
  for (const member of teamMembers) addRecipient(member.user.email);
  if (recipients.length === 0) return;

  const creatorIds = [...new Set(fired.map((c) => c.creatorId))];
  const creators = await prisma.user.findMany({
    where: { id: { in: creatorIds } },
    select: { id: true, name: true, email: true },
  });
  const nameById = new Map(
    creators.map((u) => [u.id, u.name ?? u.email ?? "Unknown creator"]),
  );

  // Same fired-alerts content for every recipient — built ONCE.
  const { subject, html } = buildCreatorTrendDigestEmail({
    orgName: org.name ?? "your workspace",
    orgType: org.orgType,
    fired: fired.map((c) => ({
      creatorName: nameById.get(c.creatorId) ?? "Unknown creator",
      title: c.title,
      alertType: c.alertType,
    })),
  });

  const day = now.toISOString().slice(0, 10);
  for (const to of recipients) {
    try {
      await enqueueEmail({
        messageKey: `creator-trend-digest:${org.id}:${day}:${normaliseEmail(to)}`,
        to,
        subject,
        html,
      });
    } catch (err) {
      // Per-recipient fail-soft: one bad email never blocks the rest.
      console.error(
        `[creator-trend-alerts] digest enqueue failed for org ${org.id} recipient ${normaliseEmail(to)}:`,
        err,
      );
    }
  }
}

/** Evaluate + persist one org. Throws only on org-level query failure. */
async function evaluateOrg(
  org: OrgRow,
  now: Date,
): Promise<{
  creators: number;
  upserted: number;
  autoDismissed: number;
  skippedInCooldown: number;
  errors: number;
}> {
  const members = await prisma.brandMembership.findMany({
    where: { brandId: org.id },
    select: { creatorId: true },
  });
  const memberIds = members.map((m) => m.creatorId);
  if (memberIds.length === 0) {
    return { creators: 0, upserted: 0, autoDismissed: 0, skippedInCooldown: 0, errors: 0 };
  }

  const brandLens = org.orgType === "BRAND";

  // Account universe for the lens — also the lifetime-groupBy id → creator map.
  const accounts = await prisma.connectedAccount.findMany({
    where: orgCanonicalAccountWhere(memberIds, brandLens ? org.id : undefined),
    select: { id: true, userId: true },
  });
  const creatorByAccount = new Map(accounts.map((a) => [a.id, a.userId]));

  // ONE windowed scan per org. Lean, MONEY-FREE select (both lenses).
  const posts = await prisma.platformPost.findMany({
    where: {
      connectedAccount: orgCanonicalAccountWhere(
        memberIds,
        brandLens ? org.id : undefined,
      ),
      postedAt: { gte: utcDaysAgo(SCAN_DAYS_AGO, now) },
      // BRAND lens only: marked-irrelevant posts drop out of brand stats
      // (constraint 2 — column verified present). No-scope readers keep them.
      ...(brandLens ? { markedIrrelevantAt: null } : {}),
    },
    select: {
      // `id` is post IDENTITY (money-free) — BREAKOUT_POST keys each breakout
      // post's alert on it so multiple breakouts never collapse into one.
      id: true,
      viewCount: true,
      likeCount: true,
      commentCount: true,
      postedAt: true,
      connectedAccount: { select: { userId: true } },
    },
  });

  // Lifetime stats (date-unbounded, same lens scope) for the dormancy /
  // breakout / cadence lifetime guards.
  const lifetimeRows = await prisma.platformPost.groupBy({
    by: ["connectedAccountId"],
    where: {
      connectedAccountId: { in: accounts.map((a) => a.id) },
      ...(brandLens ? { markedIrrelevantAt: null } : {}),
    },
    _count: { _all: true },
    _max: { postedAt: true },
  });
  const lifetimeByCreator = new Map<
    string,
    { lifetimeVideos: number; lastPostedAt: Date | null }
  >();
  for (const row of lifetimeRows) {
    const creatorId = creatorByAccount.get(row.connectedAccountId);
    if (!creatorId) continue;
    const acc = lifetimeByCreator.get(creatorId) ?? {
      lifetimeVideos: 0,
      lastPostedAt: null,
    };
    acc.lifetimeVideos += row._count._all;
    const last = row._max.postedAt;
    if (last && (!acc.lastPostedAt || last > acc.lastPostedAt)) {
      acc.lastPostedAt = last;
    }
    lifetimeByCreator.set(creatorId, acc);
  }

  // Group the scan per creator (bounded: ≤35 days of posts per org).
  const postsByCreator = new Map<string, TrendPostInput[]>();
  for (const p of posts) {
    const creatorId = p.connectedAccount.userId;
    const list = postsByCreator.get(creatorId) ?? [];
    list.push({
      postId: p.id,
      viewCount: p.viewCount,
      likeCount: p.likeCount,
      commentCount: p.commentCount,
      postedAt: p.postedAt,
    });
    postsByCreator.set(creatorId, list);
  }

  // Per-creator evaluation — fail-soft so one bad creator never blocks the rest.
  const candidates: CandidateAlert[] = [];
  let errors = 0;
  for (const creatorId of memberIds) {
    try {
      const agg = computeCreatorAggregates(
        creatorId,
        postsByCreator.get(creatorId) ?? [],
        lifetimeByCreator.get(creatorId) ?? {
          lifetimeVideos: 0,
          lastPostedAt: null,
        },
        now,
      );
      candidates.push(...evaluateCreatorTrends(agg, undefined, now));
    } catch (err) {
      errors += 1;
      console.error(
        `[creator-trend-alerts] creator ${creatorId} (org ${org.id}) evaluation failed:`,
        err,
      );
    }
  }

  // Load the org's existing rows ONCE, plan, execute (R9).
  const existing: ExistingTrendAlertRow[] =
    await prisma.creatorTrendAlert.findMany({
      where: { brandId: org.id },
      select: {
        id: true,
        creatorId: true,
        alertType: true,
        period: true,
        cooldownUntil: true,
        dismissedAt: true,
      },
    });
  const plan = planWrites(existing, candidates, now);
  const { upserted, autoDismissed, fired } = await executeTrendWritePlan(
    org.id,
    plan,
    now,
  );

  // Digest email to the org team — fail-soft, never blocks the run.
  try {
    await sendOrgDigest(org, fired, now);
  } catch (err) {
    console.error(
      `[creator-trend-alerts] digest email failed for org ${org.id}:`,
      err,
    );
  }

  try {
    await autoPingTrendWins(org.id, fired);
  } catch (err) {
    console.error(
      `[creator-trend-alerts] discord auto-ping failed for org ${org.id}:`,
      err,
    );
  }

  return {
    creators: memberIds.length,
    upserted,
    autoDismissed,
    skippedInCooldown: plan.skippedInCooldown,
    errors,
  };
}

/**
 * Evaluate creator trends for EVERY org (brands + communities). Fail-soft at
 * the org level: a failing org is logged + filed as a SystemAlert and the run
 * continues.
 */
export async function evaluateAllCreatorTrends(
  now: Date = new Date(),
): Promise<TrendRunSummary> {
  const orgs: OrgRow[] = await prisma.user.findMany({
    // alertsEnabled=false (Settings → Features) is the org's Alerts MASTER
    // toggle — excluding it here also stops sendOrgDigest emails and the
    // Discord auto-ping below, since both run per-org inside this loop.
    where: { role: "BRAND", alertsEnabled: true },
    select: {
      id: true,
      orgType: true,
      email: true,
      name: true,
      emailOnCreatorAlerts: true,
    },
  });

  const summary: TrendRunSummary = {
    orgs: orgs.length,
    creators: 0,
    upserted: 0,
    autoDismissed: 0,
    skippedInCooldown: 0,
    errors: 0,
  };

  for (const org of orgs) {
    try {
      const r = await evaluateOrg(org, now);
      summary.creators += r.creators;
      summary.upserted += r.upserted;
      summary.autoDismissed += r.autoDismissed;
      summary.skippedInCooldown += r.skippedInCooldown;
      summary.errors += r.errors;
      console.log(
        `[creator-trend-alerts] org=${org.id} lens=${org.orgType} creators=${r.creators} upserted=${r.upserted} autoDismissed=${r.autoDismissed} skipped=${r.skippedInCooldown} errors=${r.errors}`,
      );
    } catch (err) {
      summary.errors += 1;
      console.error(`[creator-trend-alerts] org ${org.id} failed:`, err);
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_CREATOR_TREND_ALERTS,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: `Creator trend evaluation failed for org ${org.id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
        error: err,
      }).catch(() => {});
    }
  }

  return summary;
}
