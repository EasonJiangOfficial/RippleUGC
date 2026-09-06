/**
 * GET /api/admin — return platform-wide stats (requires ADMIN session)
 *
 * The old POST /api/admin password-login endpoint has been removed.
 * Admin access is now granted by setting adminRole = "ADMIN" on the User row
 * in the database. Authentication goes through the normal NextAuth session flow.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  countTrialPostsPublished,
  isTrialOver,
  TRIAL_FREE_POSTS,
  TRIAL_POSTS_SELECT,
} from "@/lib/trial-gate";
import { grantTrialCredits } from "@/lib/credits";
import { toNum } from "@/lib/money";
import { startOfDay, subDays } from "date-fns";
import { requireAdmin, requireAdminAny, callerAdminGrants } from "@/lib/admin-auth";
import {
  ADMIN_OVERRIDE_SUBSCRIPTION_ID,
  cancelStripeSubscription,
  isRealStripeSubscriptionId,
} from "@/lib/plan";
import { z } from "zod";
import { monthlyRevenueDetail } from "@/lib/pricing-revenue";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { routeHandler, parseJsonBody } from "@/lib/api/json-boundary";

// ─── User row → response shape ─────────────────────────────────────────────
// Shared by the Stats-tab leaderboard (topUsers) and the Manage-tab full
// creators list (allUsers). Keep the field set identical so the same row
// component can render either list.

interface UserRowInput {
  id: string;
  email: string;
  name: string | null;
  plan: string;
  adminRole: string;
  emailOnOpsAlerts: boolean;
  onboardingCompleted: boolean;
  trialEndsAt: Date | null;
  stripeSubscriptionId: string | null;
  creatorTrialGrantedAt: Date | null;
  scheduledPosts: { createdAt: Date }[];
  _count: { scheduledPosts: number };
}

/** Org affiliations derived from BrandMembership + BrandTeamMember rows —
 *  accounts can hold several at once (e.g. community leader + brand creator). */
export interface UserAffiliations {
  communities: string[];
  brands: string[];
  /** Org names where the user holds a TEAM SEAT (BrandTeamMember) — staff of
   *  a community/brand rather than (or in addition to) a creator member. */
  staff: string[];
}

function mapUserRow(
  u: UserRowInput,
  affiliations?: Map<string, UserAffiliations>,
) {
  // ⚠️ POSTS **AND** DAYS — whichever lands first (v2/catchup <- main merge,
  // 2026-08-31). The 2026-08-15 ruling this block was written under deleted the
  // clock and the owner has since overridden it himself: *"When I said there was
  // no clock, I didn't think about the system enough back then. Override that
  // and implement the seven-day trial thing again"*.
  //
  // `trialEndsAt` is therefore read TWICE and the two readings do not conflict:
  // for PRESENCE (does this account have a trial at all) and, via `isTrialOver`,
  // as the seven-day expiry. Without the second one this panel showed an
  // operator "trial user, 3 free posts left" for an account the app had already
  // walled on the clock — the admin view disagreeing with the gate about who is
  // on a trial is exactly the confusion this row exists to prevent.
  const trialPostsUsed = countTrialPostsPublished(u);
  const isTrialUser =
    (u.plan === "PRO" || u.plan === "MAX") &&
    !u.stripeSubscriptionId &&
    !!u.trialEndsAt &&
    !isTrialOver({ ...u, trialPostsPublished: trialPostsUsed });
  const aff = affiliations?.get(u.id);
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    plan: u.plan,
    adminRole: u.adminRole,
    emailOnOpsAlerts: u.emailOnOpsAlerts,
    onboardingCompleted: u.onboardingCompleted,
    postCount: u._count.scheduledPosts,
    trialUser: isTrialUser,
    /** Free videos left in the trial, or null when this account has no live trial. */
    trialPostsLeft: isTrialUser ? TRIAL_FREE_POSTS - trialPostsUsed : null,
    trialEndsAt: u.trialEndsAt?.toISOString() ?? null,
    communities: aff?.communities ?? [],
    brands: aff?.brands ?? [],
    staff: aff?.staff ?? [],
  };
}

// ─── GET — return stats ──────────────────────────────────────────────────────

export async function GET(_req: NextRequest) {
  /**
   * ═══ TWO TABS READ THIS ONE HANDLER ════════════════════════════════════
   * The Stats tab wants the revenue tiles; the Manage tab wants
   * `posts.allUsers` and `brands.brandList`. Gating the whole route on
   * `page:stats` alone meant a `page:manage`-only admin (the built-in Support
   * preset) 403'd here and got a Manage tab with NO brand list and NO creator
   * list — the same "read by two different tabs" case `requireAdminAny` was
   * written for.
   *
   * Widening the door means narrowing the room: the money fields below are
   * now gated on `page:stats` the way `allUsers` is already gated on
   * `page:manage`, so neither grant leaks the other's data.
   */
  const { error } = await requireAdminAny(["page:stats", "page:manage"]);
  if (error) return error;

  /**
   * ═══ `allUsers` IS THE MANAGE TAB'S DATASET, NOT A STAT ═════════════════
   * This handler is gated on `page:stats`, but its response carried
   * `posts.allUsers` — EVERY user's id, email, name, plan, `adminRole` and org
   * affiliations. That made the owner's whole premise ("I don't want this
   * admin to see the Users page at all") unenforceable: hiding the Manage tab
   * hid a button, while the Stats tab handed over the same rows as JSON. It
   * was also the enumeration step for picking a full admin to delete.
   *
   * `callerAdminGrants()` returns `null` for a FULL admin, so their response
   * is byte-for-byte what it always was. A scoped admin gets the list only
   * when they actually hold `page:manage`; otherwise the key stays present and
   * empty — the shape never changes, so no client branches on its absence.
   */
  const callerGrants = await callerAdminGrants();
  const canSeeAllUsers = callerGrants === null || callerGrants.includes("page:manage");
  /**
   * The mirror of `canSeeAllUsers`, for the same reason. `page:stats` is
   * flagged sensitive in the surface registry precisely because it is the
   * revenue dashboard, so a `page:manage`-only admin must not read MRR or
   * payment volume off this response. Same discipline as above: the keys stay
   * present and zeroed, so the shape never changes and no client branches on
   * their absence.
   */
  const canSeeMoney = callerGrants === null || callerGrants.includes("page:stats");

  const now = new Date();
  const oneDayAgo = subDays(now, 1);
  const sevenDaysAgo = subDays(now, 7);
  const thirtyDaysAgo = subDays(now, 30);

  // Run all queries in parallel
  const [
    totalUsers,
    freeUsers,
    proUsers,
    nonPayingMaxUsers,
    adminUsers,
    activeUsers7d,
    newUsersToday,
    newUsersWeek,
    newUsersMonth,
    totalPosts,
    scheduledPosts,
    publishedPosts,
    failedPosts,
    topUsers,
    allUsers,
    totalSessions,
    completedSessions,
    failedSessions,
    activeSubscriptionUsers,
    // Signup trend (last 30 days, grouped by date)
    signupTrend,
    // Brand analytics
    totalBrands,
    brandUsers,
    totalPayments,
    sentPayments,
    pendingPayments,
    totalPaymentVolume,
    sentPaymentVolume,
    // TikTok active-creator cap failures (the reason only lives in PostLog.message).
    tiktokCapFailures24h,
    tiktokCapFailures7d,
    // Affiliation badges (Manage tab)
    allMemberships,
    allTeamSeats,
  ] = await Promise.all([
    // User analytics
    prisma.user.count(),
    prisma.user.count({ where: { plan: "FREE" } }),
    // "Pro Users" = genuinely COMMITTED Pro/Max — a real Stripe subscription OR
    // the admin-override grant. Registration sets plan="MAX" for the
    // trial and it is never auto-downgraded, so a plain `plan IN (PRO,MAX)`
    // count folds in every active + lapsed-undecided trial (stripeSubscriptionId
    // = null) and badly inflates the "paying" number. Filtering on a non-null
    // subscription id excludes those non-paying MAX rows. (effectivePlan now
    // gates their ACCESS to FREE; this fixes the COUNT.)
    prisma.user.count({
      where: {
        plan: { in: ["PRO", "MAX"] },
        stripeSubscriptionId: { not: null },
      },
    }),
    // Non-paying MAX rows — active OR lapsed trials still on plan=MAX with no
    // real subscription. Surfaced so the inflation is visible, not hidden.
    prisma.user.count({
      where: { plan: { in: ["PRO", "MAX"] }, stripeSubscriptionId: null },
    }),
    prisma.user.count({ where: { plan: "ADMIN" } }),
    prisma.user.count({
      where: {
        scheduledPosts: {
          some: { createdAt: { gte: sevenDaysAgo } },
        },
      },
    }),
    prisma.user.count({
      where: {
        createdAt: { gte: startOfDay(now) },
      },
    }),
    prisma.user.count({
      where: { createdAt: { gte: sevenDaysAgo } },
    }),
    prisma.user.count({
      where: { createdAt: { gte: thirtyDaysAgo } },
    }),

    // Posting analytics
    prisma.scheduledPost.count(),
    prisma.scheduledPost.count({ where: { status: "SCHEDULED" } }),
    prisma.scheduledPost.count({ where: { status: "PUBLISHED" } }),
    prisma.scheduledPost.count({ where: { status: "FAILED" } }),

    // Top 10 most active users (used by the Stats tab leaderboard widget).
    prisma.user.findMany({
      select: {
        id: true,
        email: true,
        name: true,
        plan: true,
        adminRole: true,
        emailOnOpsAlerts: true,
        onboardingCompleted: true,
        trialEndsAt: true,
        stripeSubscriptionId: true,
        creatorTrialGrantedAt: true,
        scheduledPosts: TRIAL_POSTS_SELECT,
        _count: { select: { scheduledPosts: true } },
      },
      orderBy: { scheduledPosts: { _count: "desc" } },
      take: 10,
    }),

    // All users (used by the Manage tab "Creators" list). Newest first
    // so freshly-seeded accounts (e.g. the App Review reviewer) surface
    // immediately. Capped at 500 as a safety net — paginate later if we
    // ever grow past that.
    prisma.user.findMany({
      select: {
        id: true,
        email: true,
        name: true,
        plan: true,
        adminRole: true,
        emailOnOpsAlerts: true,
        onboardingCompleted: true,
        trialEndsAt: true,
        stripeSubscriptionId: true,
        creatorTrialGrantedAt: true,
        scheduledPosts: TRIAL_POSTS_SELECT,
        _count: { select: { scheduledPosts: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 500,
    }),

    // Bot analytics
    prisma.engagementSession.count(),
    prisma.engagementSession.count({ where: { status: "COMPLETED" } }),
    prisma.engagementSession.count({ where: { status: "FAILED" } }),

    // Revenue — ONLY genuinely-paying PRO/MAX subscribers. A real Stripe
    // `sub_` excludes app-level trials (null sub) and admin comps
    // ("admin-override"); the explicit trial guard below additionally drops
    // anyone still inside a free trial (e.g. a Stripe-native trialing sub) so
    // a trial is never counted as revenue until it converts (owner's ask).
    prisma.user.findMany({
      where: {
        plan: { in: ["PRO", "MAX"] },
        stripeSubscriptionId: { startsWith: "sub_" },
        // NOTE: this date test is about a STRIPE-NATIVE trialing subscription,
        // not Ripple's own free trial — Ripple's trial has no clock and every
        // `sub_` holder is already excluded from it by `isTrialFunded`. Left as
        // is deliberately: it is admin revenue reporting, not the trial rule.
        OR: [{ trialEndsAt: null }, { trialEndsAt: { lte: now } }],
      },
      // stripePriceAmountCents/Interval = what Stripe ACTUALLY bills. Without
      // them a grandfathered subscriber (spec P4: retired price, kept forever)
      // is priced at their tier's CURRENT list price, which inflated this MRR
      // total — an early-bird MAX at $49/mo counted as $349/mo.
      select: {
        plan: true,
        stripePriceId: true,
        stripePriceAmountCents: true,
        stripePriceInterval: true,
        // Best available "subscriber since" evidence — what will separate a
        // pre-V2 LEGACY subscriber from a NEW V2 subscriber once the V2 list
        // prices go live. See lib/pricing-legacy.ts.
        createdAt: true,
      },
    }),

    // Signup trend — raw query to group by date
    prisma.$queryRaw<{ date: string; count: bigint }[]>`
      SELECT DATE("createdAt") as date, COUNT(*)::bigint as count
      FROM "User"
      WHERE "createdAt" >= ${thirtyDaysAgo}
      GROUP BY DATE("createdAt")
      ORDER BY date ASC
    `,

    // Brand analytics
    prisma.user.count({ where: { role: "BRAND" } }),
    prisma.user.findMany({
      where: { role: "BRAND" },
      select: {
        id: true,
        email: true,
        brandName: true,
        adminRole: true,
        orgType: true,
        createdAt: true,
        onboardingCompleted: true,
        _count: {
          select: {
            brandCampaigns: true,
          },
        },
        brandCampaigns: {
          select: {
            id: true,
            name: true,
            _count: {
              select: {
                scheduledPosts: true,
              },
            },
          },
        },
      },
      orderBy: { createdAt: "desc" },
      take: 20,
    }),
    prisma.payment.count(),
    prisma.payment.count({ where: { status: "SENT" } }),
    prisma.payment.count({ where: { status: "PENDING" } }),
    prisma.payment.aggregate({ _sum: { amount: true } }),
    prisma.payment.aggregate({
      where: { status: "SENT" },
      _sum: { amount: true },
    }),
    // TikTok cap-failure log lines (publishing health). The cap reason is stored
    // ONLY as free text in PostLog.message, so we match on it; admin-only +
    // time-windowed so the un-indexed substring scan stays bounded.
    prisma.postLog.count({
      where: {
        level: "ERROR",
        createdAt: { gte: oneDayAgo },
        message: { contains: "reached_active_user_cap" },
      },
    }),
    prisma.postLog.count({
      where: {
        level: "ERROR",
        createdAt: { gte: sevenDaysAgo },
        message: { contains: "reached_active_user_cap" },
      },
    }),
    // Affiliation badges: every creator-side org membership and every org-team
    // seat, with the org's kind + display name. Joined onto the user lists
    // below so the Manage tab can badge accounts as COMMUNITY / BRAND (e.g. a
    // free creator who is a community leader still reads as "community").
    prisma.brandMembership.findMany({
      select: {
        creatorId: true,
        brand: {
          select: { orgType: true, brandName: true, name: true, email: true },
        },
      },
    }),
    prisma.brandTeamMember.findMany({
      select: {
        userId: true,
        brand: {
          select: { orgType: true, brandName: true, name: true, email: true },
        },
      },
    }),
  ]);

  // Fold memberships + team seats into per-user affiliation badge lists.
  // Dedupe org names per user (a leader who is also a member of the same org
  // gets one badge, not two).
  const affiliationsByUser = new Map<string, UserAffiliations>();
  const addAffiliation = (
    userId: string,
    org: { orgType: string; brandName: string | null; name: string | null; email: string },
    opts?: { staff?: boolean },
  ) => {
    const entry =
      affiliationsByUser.get(userId) ?? { communities: [], brands: [], staff: [] };
    const label = org.brandName || org.name || org.email;
    const bucket =
      org.orgType === COMMUNITY_ORG_TYPE ? entry.communities : entry.brands;
    if (!bucket.includes(label)) bucket.push(label);
    // Team seats additionally mark the account as STAFF of that org (distinct
    // from being one of its creators — owner ask 2026-07-01).
    if (opts?.staff && !entry.staff.includes(label)) entry.staff.push(label);
    affiliationsByUser.set(userId, entry);
  };
  for (const m of allMemberships) addAffiliation(m.creatorId, m.brand);
  for (const t of allTeamSeats) addAffiliation(t.userId, t.brand, { staff: true });

  // Average posts per user
  const avgPostsPerUser =
    totalUsers > 0 ? Math.round((totalPosts / totalUsers) * 10) / 10 : 0;
  const activeSubscriptions = activeSubscriptionUsers.length;
  // Per-subscriber provenance, summed. `mrr` is unchanged in SHAPE; the
  // counters say how much of it is a GUESS and how much rests on the LEGACY
  // cohort price, so the headline can never launder either into a confident
  // total.
  //
  // ⚠️ THE HEADLINE CARRIED THE SAME DEFECT AS THE PER-ROW TABLE. Every paying
  // Pro/Max account in production predates V2, so before lib/pricing-legacy.ts
  // this reduce priced ~150 legacy subscribers at the V2 list prices that are
  // not live — inflating platform MRR by roughly 7x on the MAX rows alone.
  // Fixing `monthlyRevenueDetail` fixes this total by construction; the
  // explicit mapping below exists only to pass `subscriberSince`.
  const mrrDetails = activeSubscriptionUsers.map((u) =>
    monthlyRevenueDetail({
      plan: u.plan,
      stripePriceId: u.stripePriceId,
      stripePriceAmountCents: u.stripePriceAmountCents,
      stripePriceInterval: u.stripePriceInterval,
      subscriberSince: u.createdAt,
    }),
  );
  const mrr = mrrDetails.reduce((sum, d) => sum + d.amount, 0);
  const mrrEstimatedSubscribers = mrrDetails.filter(
    (d) => d.basis === "list-price-estimate",
  ).length;
  const mrrEstimatedAmount = mrrDetails
    .filter((d) => d.basis === "list-price-estimate")
    .reduce((sum, d) => sum + d.amount, 0);
  const mrrLegacySubscribers = mrrDetails.filter(
    (d) => d.basis === "legacy-price",
  ).length;
  const mrrLegacyAmount = mrrDetails
    .filter((d) => d.basis === "legacy-price")
    .reduce((sum, d) => sum + d.amount, 0);

  return NextResponse.json({
    users: {
      total: totalUsers,
      free: freeUsers,
      pro: proUsers,
      // Active/lapsed trials still on plan=MAX with no real subscription — NOT
      // paying. Surfaced so "Pro Users" stays a true paying count.
      nonPayingMax: nonPayingMaxUsers,
      admin: adminUsers,
      active7d: activeUsers7d,
      newToday: newUsersToday,
      newThisWeek: newUsersWeek,
      newThisMonth: newUsersMonth,
      signupTrend: signupTrend.map((r) => ({
        date: r.date,
        count: Number(r.count),
      })),
    },
    posts: {
      total: totalPosts,
      scheduled: scheduledPosts,
      published: publishedPosts,
      failed: failedPosts,
      avgPerUser: avgPostsPerUser,
      /**
       * SAME GATE AS `allUsers`, BECAUSE IT IS THE SAME PROJECTION.
       * `topUsers` is `mapUserRow` too — id, email, name, plan, `adminRole`,
       * trial state and every brand/community/staff affiliation. Gating only
       * `allUsers` left the identical rows readable beside it, so the docblock
       * above ("hiding the Manage tab hid a button, while the Stats tab handed
       * over the same rows as JSON … the enumeration step for picking a full
       * admin to delete") was still true through this key. The Stats tab's
       * "Top 10 Most Active Users" card is `length > 0`-guarded, so a
       * stats-only admin simply does not get that card.
       */
      topUsers: canSeeAllUsers
        ? topUsers.map((u) => mapUserRow(u, affiliationsByUser))
        : [],
      allUsers: canSeeAllUsers
        ? allUsers.map((u) => mapUserRow(u, affiliationsByUser))
        : [],
    },
    publishing: {
      // How often TikTok's app-level posting cap (reached_active_user_cap) is
      // being hit — the signal for whether PFM's shared TikTok client quota
      // needs raising (or we move to our own audited TikTok app).
      tiktokCapFailures24h,
      tiktokCapFailures7d,
    },
    bot: {
      totalSessions,
      completed: completedSessions,
      failed: failedSessions,
    },
    revenue: {
      activeSubscriptions: canSeeMoney ? activeSubscriptions : 0,
      mrr: canSeeMoney ? mrr : 0,
      /** Subscribers inside `mrr` priced from LIST PRICE because their real
       *  amount is unknown (no recorded amount + missing/RETIRED price id). */
      mrrEstimatedSubscribers: canSeeMoney ? mrrEstimatedSubscribers : 0,
      /** How many dollars of `mrr` those estimated subscribers contribute. */
      mrrEstimatedAmount: canSeeMoney ? mrrEstimatedAmount : 0,
      /** Subscribers inside `mrr` priced at the PRE-V2 LEGACY plan price
       *  (lib/pricing-legacy.ts) — a known cohort figure, not a guess, and
       *  today that is expected to be nearly every paying Pro/Max account. */
      mrrLegacySubscribers: canSeeMoney ? mrrLegacySubscribers : 0,
      /** How many dollars of `mrr` those legacy subscribers contribute. */
      mrrLegacyAmount: canSeeMoney ? mrrLegacyAmount : 0,
    },
    brands: {
      total: totalBrands,
      /**
       * Same gate again, for the same reason: this roster carries every org's
       * e-mail and is the Manage tab's OTHER dataset (AdminManageTab.tsx:146).
       * Both tabs render it `length > 0`-guarded, so an empty array hides the
       * card rather than breaking either one.
       */
      brandList: !canSeeAllUsers
        ? []
        : brandUsers.map((b) => ({
            id: b.id,
            email: b.email,
            brandName: b.brandName,
            orgType: b.orgType,
            createdAt: b.createdAt,
            onboardingCompleted: b.onboardingCompleted,
            campaignCount: b._count.brandCampaigns,
            campaigns: b.brandCampaigns.map((c) => ({
              id: c.id,
              name: c.name,
              postCount: c._count.scheduledPosts,
            })),
          })),
      payments: {
        total: totalPayments,
        sent: sentPayments,
        pending: pendingPayments,
        totalVolume: canSeeMoney ? toNum(totalPaymentVolume._sum.amount) : 0,
        sentVolume: canSeeMoney ? toNum(sentPaymentVolume._sum.amount) : 0,
      },
    },
  });
}

// ─── PATCH — update a user's plan (admin only) ───────────────────────────────

const updateUserSchema = z.object({
  userId: z.string().min(1),
  // LITE is Ripple V2's entry paid tier (see `enum Plan` in prisma/schema.prisma).
  // It must stay in this z.enum, otherwise an admin comping a user to LITE 400s
  // at validation instead of reaching the plan branch below.
  plan: z.enum(["FREE", "LITE", "PRO", "MAX", "ADMIN"]).optional(),
  // adminRole is a separate field from `plan`: it controls /admin access AND
  // (as REVIEWER) direct Meta/TikTok provider routing — NOT a posting gate;
  // the user-level `canPostForUser` gate no longer exists and posting is
  // enabled for everyone. Flipping plan does NOT
  // change adminRole. Self-demotion is allowed (we don't block the caller
  // from demoting their own row) — the caller can run the seed script if
  // they lock themselves out. REVIEWER must be settable here (cross-feature
  // P1-3): the entire direct-provider routing depends on it, and there was
  // previously no way to grant or revoke it via the panel.
  adminRole: z.enum(["USER", "ADMIN", "REVIEWER"]).optional(),
  emailOnOpsAlerts: z.boolean().optional(),
  onboardingCompleted: z.boolean().optional(),
  trialDays: z.number().int().min(0).max(365).optional(),
}).refine(
  (data) =>
    data.plan !== undefined ||
    data.adminRole !== undefined ||
    data.emailOnOpsAlerts !== undefined ||
    data.onboardingCompleted !== undefined ||
    data.trialDays !== undefined,
  { message: "At least one field to update must be provided" },
).refine(
  // `plan` and `trialDays` both write `updateData.plan` — sending both made
  // `trialDays` silently clobber an explicit `plan` (cross-feature P1-2).
  // Reject the ambiguous combination so the admin's intent is never guessed.
  (data) => !(data.plan !== undefined && data.trialDays !== undefined),
  { message: "Set either `plan` or `trialDays`, not both. They conflict." },
);

async function patchHandler(req: NextRequest) {
  const { error } = await requireAdmin("page:manage");
  if (error) return error;

  const body = await parseJsonBody(req);
  const parsed = updateUserSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten().fieldErrors }, { status: 400 });
  }

  const { userId, plan, adminRole, emailOnOpsAlerts, onboardingCompleted, trialDays } = parsed.data;

  /**
   * ═══ THE SECOND ESCALATION DOOR ═════════════════════════════════════════
   * `POST /api/admin/admins` is the obvious one and is full-admin-only. THIS
   * handler is the other one: it writes `adminRole`, and it is wired into BOTH
   * the Manage tab and the innocuous-looking STATS tab (handleToggleAdminRole
   * in app/admin/page.tsx). A scoped admin who could reach it could make
   * itself a full admin and the whole permission model would be decorative.
   *
   * So `page:manage` gets you the screen, and NOTHING MORE than the screen:
   * the two dangerous field groups re-check BEFORE any write, and the
   * adminRole check is a BARE `requireAdmin()` — full admin only, forever.
   */
  if (adminRole !== undefined) {
    const full = await requireAdmin();
    if (full.error) return full.error;
  }
  // Changing a plan or granting trial days is a money decision, and deleting
  // is irreversible; both sit behind the same destructive grant as
  // /api/admin/users DELETE.
  if (plan !== undefined || trialDays !== undefined) {
    const destructive = await requireAdmin("manage.destructive");
    if (destructive.error) return destructive.error;
  }

  /**
   * ═══ `plan: "ADMIN"` IS A THIRD ESCALATION DOOR ═════════════════════════
   * `adminRole` is walled above by a bare requireAdmin(). `plan` was not, and
   * the zod enum accepts "ADMIN" — which is not a billing tier, it is a power:
   * `creditUnlimited` in lib/plan.ts makes the account never spend a credit,
   * and it bypasses the trial gate and checkout. A scoped admin holding only
   * `manage.destructive` could grant it to itself (or to a confederate) and
   * take every paid feature for free, without ever touching `adminRole`.
   *
   * THE TIGHTER RULE, DELIBERATELY: a scoped admin may not set `plan: "ADMIN"`
   * on ANYONE — not just not on itself. "Not on yourself" is trivially beaten
   * with a second account, and there is no legitimate support reason to hand
   * out unlimited credits from a delegated grant. Comping a customer uses
   * LITE/PRO/MAX, which stay available. A full admin is unaffected.
   */
  if (plan === "ADMIN") {
    const full = await requireAdmin();
    if (full.error) return full.error;
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, plan: true, stripeSubscriptionId: true },
  });
  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  // ═══ ONE GUARD FOR BOTH BRANCHES THAT CLOBBER `stripeSubscriptionId` ══════
  // Setting `trialDays` NULLS the id; setting `plan` to a paid tier OVERWRITES
  // it with the `"admin-override"` sentinel. Both desync local state from
  // Stripe (post-mortem #10), and until now only the trial half was guarded.
  //
  // ⚠️ THE PLAN HALF IS THE ONE THAT ACTUALLY HAPPENS. "Comp this paying
  // customer to PRO for a month" is routine launch support, and it did two
  // irreversible things at once: Stripe KEPT BILLING them (nothing is
  // cancelled here), and the `sub_…` id needed to cancel or refund was
  // destroyed. `syncPlanFromStripe` skips the sentinel by design, so nothing
  // ever reconciled it back — recovery meant finding the customer by hand in
  // the Stripe dashboard.
  //
  // ⛳ `isRealStripeSubscriptionId` (lib/plan.ts), NOT a local
  // `.startsWith("sub_")`. It is the predicate every other real-payer gate in
  // the repo reads, and it already returns false for BOTH sentinels
  // (`admin-override`, `dual-account-max`) — which are exactly the values that
  // must stay clobberable. A second, hand-rolled notion of "real" is how these
  // two branches drifted apart in the first place.
  //
  // `plan: "FREE"` is deliberately ABSENT from this list: it already calls
  // `cancelStripeSubscription` before clearing the fields, so it is the one
  // path that stops billing on purpose. Refusing it would remove the only
  // in-product way to cancel somebody.
  const clobbersSubscriptionId =
    trialDays !== undefined ||
    (plan !== undefined && plan !== "FREE");
  if (clobbersSubscriptionId && isRealStripeSubscriptionId(user.stripeSubscriptionId)) {
    return NextResponse.json(
      {
        error:
          "User has an active Stripe subscription (" +
          user.stripeSubscriptionId +
          "). Cancel it on Stripe first, then re-apply. Overwriting it here " +
          "would leave Stripe billing them AND destroy the id needed to cancel " +
          "or refund.",
      },
      { status: 409 },
    );
  }

  // Build the update payload
  const updateData: import("@prisma/client").Prisma.UserUpdateInput = {};

  if (plan !== undefined) {
    updateData.plan = plan;
    if (plan === "FREE") {
      // Cancel the active Stripe subscription before clearing DB fields
      await cancelStripeSubscription(userId);
      updateData.stripeSubscriptionId = null;
      updateData.stripePriceId = null;
      // Cleared with the price id — see the webhook's deactivatePro.
      updateData.stripePriceAmountCents = null;
      updateData.stripePriceInterval = null;
      updateData.planExpiresAt = null;
    } else if (
      plan === "LITE" ||
      plan === "PRO" ||
      plan === "MAX" ||
      plan === "ADMIN"
    ) {
      // Mark as admin-override so syncPlanFromStripe doesn't downgrade.
      updateData.stripeSubscriptionId = ADMIN_OVERRIDE_SUBSCRIPTION_ID;
    }
  }

  if (adminRole !== undefined) {
    updateData.adminRole = adminRole;
  }

  if (emailOnOpsAlerts !== undefined) {
    updateData.emailOnOpsAlerts = emailOnOpsAlerts;
  }

  if (onboardingCompleted !== undefined) {
    updateData.onboardingCompleted = onboardingCompleted;
  }

  if (trialDays !== undefined) {
    if (trialDays === 0) {
      // ⚠️ NULL, NOT `new Date(0)`. A past date USED to mean "expired"; with the
      // clock deleted (owner ruling 2026-08-15) `trialEndsAt` is only the MARKER
      // that a trial exists, so an epoch date would have left the trial LIVE
      // with a full budget — the exact opposite of what this control does.
      // Clearing the marker is what genuinely ends a trial now.
      updateData.trialEndsAt = null;
      updateData.plan = "FREE";
      updateData.stripeSubscriptionId = null;
    } else {
      updateData.trialEndsAt = new Date(Date.now() + trialDays * 24 * 60 * 60 * 1000);
      updateData.plan = "MAX";
      // Clear subscription so syncPlanFromStripe treats this as a trial user
      updateData.stripeSubscriptionId = null;
    }
  }

  await prisma.user.update({
    where: { id: userId },
    data: updateData,
  });

  // FUND A TRIAL THE OPERATOR JUST GRANTED (owner, 2026-08-31: *"but still
  // issue credits"*). `trialDays > 0` above stamps a fresh `trialEndsAt`, so
  // this is a trial starting and it owes the same 27.5 credits registration
  // grants — otherwise an operator-granted trial is a MAX entitlement with no
  // money in it, and the creator is refused on their first edit.
  //
  // ⚠️ ONCE PER ACCOUNT, EVER. The key inside `grantTrialCredits` is the credit
  // ACCOUNT id with no window in it, so toggling this control off and on again
  // re-arms the trial CLOCK but never re-mints credits. An operator who means
  // to re-fund an account uses the audited adjust endpoint
  // (app/api/admin/credits/[userId]/route.ts) instead, which is the whole
  // reason that endpoint exists.
  if (trialDays !== undefined && trialDays !== 0) {
    try {
      await grantTrialCredits(userId);
    } catch (grantErr) {
      console.error(`[Admin] trial credit grant failed for ${userId}:`, grantErr);
    }
  }

  if (plan !== undefined) {
    console.log(`[Admin] Set user ${userId} plan to ${plan}`);
  }
  if (adminRole !== undefined) {
    console.log(`[Admin] Set user ${userId} adminRole to ${adminRole}`);
  }
  if (emailOnOpsAlerts !== undefined) {
    console.log(`[Admin] Set user ${userId} emailOnOpsAlerts to ${emailOnOpsAlerts}`);
  }
  if (onboardingCompleted !== undefined) {
    console.log(`[Admin] Set user ${userId} onboardingCompleted to ${onboardingCompleted}`);
  }

  return NextResponse.json({ success: true, plan, adminRole, emailOnOpsAlerts, onboardingCompleted });
}

export const PATCH = routeHandler("admin PATCH", patchHandler);
