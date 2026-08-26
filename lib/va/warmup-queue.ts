/**
 * HUMAN-in-the-loop DAILY warmup queue — generation + shared helpers.
 *
 * This is the VA product's manual warmup checklist (#172). It is the ONLY
 * warmup path now: the automated engagement/warmup bot (worker/warmup.ts +
 * warmupQueue enqueue) was REMOVED 2026-07-12 (owner decision — VAs do
 * warmups, not a bot). A VA logs into each assigned creator's IG/TikTok account
 * and warms it up by hand; each account gets ONE task per UTC day.
 *
 * Eligibility deliberately does NOT reuse `isWarmupEligibleAccount` from
 * lib/posts/warmup-gate.ts: that predicate gates the *bot* and requires the
 * shelved `WARMUP_FEATURE_ENABLED` flag + stored browser cookies. A human VA
 * needs neither — they only need a live (non-disconnected) IG/TikTok account.
 * We reuse the same platform set (IG + TikTok are the warmup-relevant surfaces;
 * YouTube is API-only) but drop the bot-specific gates.
 *
 * Idempotency: `createMany({ skipDuplicates: true })` against
 * `@@unique([connectedAccountId, day])` on WarmupTask. Running twice for the
 * same day (cron retry, replica race, manual re-trigger) creates the missing
 * rows only — it never duplicates and never clobbers an in-progress task.
 *
 * MONEY-FREE: warmup scheduling only. No earnings/pay/payout is read or written.
 */
import { prisma } from "@/lib/prisma";
import { activeWarmupBrandIds } from "@/lib/warmup/entitlement";
// Client-safe constant (NO next-auth import) — this module is pulled into the
// worker bundle via worker/index.ts, which must never import server-auth code.
import { VA_TEAM_ROLE } from "@/lib/va/session";

/**
 * Platforms surfaced in the human warmup queue. Mirrors the bot's
 * WARMUP_PLATFORMS (INSTAGRAM + TIKTOK) — YouTube is API-only, no warmup.
 */
export const WARMUP_QUEUE_PLATFORMS = ["INSTAGRAM", "TIKTOK"] as const;

/**
 * The UTC day index used as WarmupTask.day — `floor(epochMs / 86_400_000)`.
 * A single monotonically increasing integer per calendar day (UTC), so it
 * sorts and compares trivially and keys the daily @@unique.
 */
export function warmupDayIndex(now: Date = new Date()): number {
  return Math.floor(now.getTime() / 86_400_000);
}

export interface GenerateWarmupSummary {
  /** The UTC day index the tasks were generated for. */
  day: number;
  /** How many active VaAssignment rows were considered. */
  assignments: number;
  /** How many warmup-eligible connected accounts were found across them. */
  eligibleAccounts: number;
  /** How many NEW WarmupTask rows were created (idempotent — 0 on a re-run). */
  created: number;
}

/**
 * Generate today's warmup tasks for every active VA assignment.
 *
 * For each VaAssignment, for each of the creator's warmup-eligible connected
 * accounts (live IG/TikTok), upsert a WarmupTask for today's UTC day index.
 * Idempotent via the @@unique([connectedAccountId, day]) + skipDuplicates.
 *
 * `vaUserId` is taken from the assignment (VaAssignment.creatorUserId is UNIQUE,
 * so each account resolves to exactly one VA).
 *
 * @param now  Injectable clock for testing / backfill. Defaults to `new Date()`.
 */
export async function generateDailyWarmupTasks(
  now: Date = new Date(),
): Promise<GenerateWarmupSummary> {
  const day = warmupDayIndex(now);

  const allAssignments = await prisma.vaAssignment.findMany({
    select: { vaUserId: true, creatorUserId: true },
  });

  if (allAssignments.length === 0) {
    return { day, assignments: 0, eligibleAccounts: 0, created: 0 };
  }

  // BILLING GATE (money-safe): the human warmup queue is a PAID product. Only
  // generate for assignments whose ORG holds an ACTIVE warmup add-on
  // entitlement. Resolve each VA's org (its oldest VA-role BrandTeamMember row —
  // the same deterministic rule requireVa uses), then keep only assignments in
  // an actively-entitled org. An org with no active add-on generates nothing.
  const vaUserIds = [...new Set(allAssignments.map((a) => a.vaUserId))];
  const vaMemberships = await prisma.brandTeamMember.findMany({
    where: { userId: { in: vaUserIds }, role: VA_TEAM_ROLE },
    select: { userId: true, brandId: true },
    orderBy: { invitedAt: "asc" },
  });
  const orgByVa = new Map<string, string>();
  for (const m of vaMemberships) {
    if (!orgByVa.has(m.userId)) orgByVa.set(m.userId, m.brandId); // oldest wins
  }
  const entitledBrandIds = await activeWarmupBrandIds([
    ...new Set(orgByVa.values()),
  ]);
  const assignments = allAssignments.filter((a) => {
    const org = orgByVa.get(a.vaUserId);
    return org !== undefined && entitledBrandIds.has(org);
  });

  if (assignments.length === 0) {
    return { day, assignments: 0, eligibleAccounts: 0, created: 0 };
  }

  const vaByCreator = new Map(
    assignments.map((a) => [a.creatorUserId, a.vaUserId]),
  );
  const creatorIds = assignments.map((a) => a.creatorUserId);

  const accounts = await prisma.connectedAccount.findMany({
    where: {
      userId: { in: creatorIds },
      disconnectedAt: null,
      platform: { in: [...WARMUP_QUEUE_PLATFORMS] },
    },
    select: { id: true, userId: true },
  });

  const rows = accounts.flatMap((acct) => {
    const vaUserId = vaByCreator.get(acct.userId);
    if (!vaUserId) return []; // defensive — every account's creator is assigned
    return [
      {
        vaUserId,
        creatorUserId: acct.userId,
        connectedAccountId: acct.id,
        day,
      },
    ];
  });

  const result =
    rows.length > 0
      ? await prisma.warmupTask.createMany({ data: rows, skipDuplicates: true })
      : { count: 0 };

  return {
    day,
    assignments: assignments.length,
    eligibleAccounts: accounts.length,
    created: result.count,
  };
}
