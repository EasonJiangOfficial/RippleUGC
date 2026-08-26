/**
 * GET /api/va/creators — the VA's assigned creators + the per-creator data a
 * VA needs to manage their posting + warmup schedules.
 *
 * ASSIGNMENT-SCOPED (IDOR guard): every row returned is keyed off
 * `requireVa().creatorIds` — the exact set of creators assigned to the acting
 * VA. A VA can never read a creator they are not assigned to, nor any other
 * VA's creators. Non-VA sessions get 401/403 from the guard.
 *
 * MONEY-FREE: this endpoint deliberately selects NO earnings / pay / payout /
 * Stripe fields. A VA manages posting + warmup, not money.
 *
 * Read-only for now. VA-driven actions that don't need new schema (e.g.
 * toggling a connected account's `autoWarmup`) are a clean follow-up seam;
 * the warmup-queue claim→run→mark→QA mechanics need new schema and ship in a
 * separate PR.
 */
import { NextResponse } from "next/server";
import { startOfDay } from "date-fns";
import { prisma } from "@/lib/prisma";
import { requireVa } from "@/lib/va/auth";
import { resolveDisplayImage } from "@/lib/resolve-image";
import { collapseLiveAccountCards } from "@/lib/accounts/collapse-live-cards";

/** Post statuses that are still "upcoming" from a scheduling standpoint. */
const UPCOMING_STATUSES = [
  "SCHEDULED",
  "PENDING_APPROVAL",
  "PUBLISHING",
] as const;

/** Max upcoming posts surfaced per creator (keeps the payload bounded). */
const UPCOMING_LIMIT = 12;

export async function GET() {
  const { creatorIds, error } = await requireVa();
  if (error) return error;

  // Not-yet-assigned VA — return an explicit empty set (the UI renders an
  // empty state). Skips the DB round-trips entirely.
  if (creatorIds.length === 0) {
    return NextResponse.json({ creators: [] });
  }

  const todayStart = startOfDay(new Date());

  // All three reads are assignment-scoped: `userId in creatorIds`. Run in
  // parallel, then stitch per creator in memory.
  const [creators, accounts, upcomingPosts] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: creatorIds } },
      select: { id: true, name: true, email: true, image: true },
    }),
    prisma.connectedAccount.findMany({
      where: { userId: { in: creatorIds }, disconnectedAt: null },
      select: {
        id: true,
        userId: true,
        platform: true,
        username: true,
        followersCount: true,
        autoWarmup: true,
        cookieLinkedAt: true,
        cookieExpiresAt: true,
        // Credential fields so collapseLiveAccountCards can keep the
        // usable row when Outstand + Post for Me share a handle.
        provider: true,
        tokenExpiresAt: true,
        needsReauthAt: true,
      },
      orderBy: { createdAt: "asc" },
    }),
    prisma.scheduledPost.findMany({
      where: {
        userId: { in: creatorIds },
        scheduledAt: { gte: todayStart },
        status: { in: [...UPCOMING_STATUSES] },
      },
      select: {
        id: true,
        userId: true,
        description: true,
        scheduledAt: true,
        status: true,
        warmupScheduled: true,
        recordWarmup: true,
        campaign: { select: { id: true, name: true, color: true } },
      },
      orderBy: { scheduledAt: "asc" },
    }),
  ]);

  // Collapse duplicate live rows (same platform + handle) to the usable
  // credential before painting chips.
  const uniqueAccounts = collapseLiveAccountCards(accounts);
  const accountsByCreator = groupBy(uniqueAccounts, (a) => a.userId);
  const postsByCreator = groupBy(upcomingPosts, (p) => p.userId);

  // Preserve the assignment order (createdAt asc from the guard) rather than
  // the arbitrary DB row order from findMany.
  const creatorById = new Map(creators.map((c) => [c.id, c]));

  const payload = await Promise.all(
    creatorIds
      .map((id) => creatorById.get(id))
      .filter((c): c is NonNullable<typeof c> => Boolean(c))
      .map(async (creator) => {
        const creatorAccounts = accountsByCreator.get(creator.id) ?? [];
        const creatorPosts = postsByCreator.get(creator.id) ?? [];
        return {
          id: creator.id,
          name: creator.name,
          email: creator.email,
          // A bare `avatars/<id>/profile.jpg` storage key in an <img src>
          // resolves against the current route and 404s to a broken-image glyph.
          // These rows render as avatars in VaDashboardView.
          image: await resolveDisplayImage(creator.image),
          accounts: creatorAccounts.map((a) => ({
            id: a.id,
            platform: a.platform,
            username: a.username,
            followersCount: a.followersCount,
            // Warmup readiness signals (existing schema): whether auto-warmup is
            // on for this account, and whether its engagement-bot cookies are
            // linked / near expiry.
            autoWarmup: a.autoWarmup,
            cookieLinked: Boolean(a.cookieLinkedAt),
            cookieExpiresAt: a.cookieExpiresAt,
          })),
          upcomingPosts: creatorPosts.slice(0, UPCOMING_LIMIT).map((p) => ({
            id: p.id,
            description: p.description,
            scheduledAt: p.scheduledAt,
            status: p.status,
            warmupScheduled: p.warmupScheduled,
            recordWarmup: p.recordWarmup,
            campaign: p.campaign,
          })),
          upcomingCount: creatorPosts.length,
        };
      }),
  );

  return NextResponse.json({ creators: payload });
}

/** Small in-memory groupBy — avoids an extra dependency. */
function groupBy<T, K>(items: readonly T[], key: (item: T) => K): Map<K, T[]> {
  const map = new Map<K, T[]>();
  for (const item of items) {
    const k = key(item);
    const bucket = map.get(k);
    if (bucket) bucket.push(item);
    else map.set(k, [item]);
  }
  return map;
}
