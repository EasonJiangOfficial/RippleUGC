/**
 * GET /api/brand/pay-cycles/[id]/roster — every creator in the brand's
 * program (BrandMembership) with their payout for ONE pay cycle. Feeds the
 * payments-page creator roster: one collapsible row per creator (avatar,
 * name, per-platform handles, cycle payout total) sorted by payout desc,
 * then name.
 *
 * Reconciliation semantics (the documented contract):
 *  - OPEN cycle  → mode "live": totals are a LIVE canonical recompute over
 *    the cycle's postedAt window via the SHARED breakdown builder
 *    (lib/video-earnings buildVideoEarningsBreakdown, which delegates every
 *    number to computeAggregatePay + the canonical attribution helper) on
 *    the brand lens (every PlatformPost on the creator's currently-connected
 *    campaign accounts). This is the SAME number the windowed videos route
 *    totals to, so the collapsed row always agrees with the expanded panel.
 *  - CLOSED/PAID cycle → mode "frozen": totals are the persisted
 *    PayCycleEntry rows — exactly what closePayCycle paid (or will pay). The
 *    expanded panel's per-video list stays live and is labeled accordingly
 *    in the UI; a member with no entry shows $0.
 *
 * Known, intentional difference of the live lens vs the cycle-entry calc:
 * entries pay Ripple-published ScheduledPosts windowed on target publishedAt,
 * while the live lens pays every synced PlatformPost windowed on postedAt
 * (the canonical brand lens since PR #333). Both run the same canonical pay
 * helpers; frozen cycles always surface the entry numbers.
 *
 * Auth: requireBrandSession; the cycle must belong to the caller's brand
 * (404 — no existence leak on foreign cycle ids).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";
import { resolveDisplayImage } from "@/lib/resolve-image";
import { toPayoutStatus, type PayoutStatus } from "@/lib/payout-status";
import {
  buildVideoEarningsBreakdown,
  type VideoEarningsPostRow,
} from "@/lib/video-earnings";

type Params = { params: Promise<{ id: string }> };

interface RosterCreator {
  id: string;
  name: string | null;
  image: string | null;
  /** Connected accounts on THIS brand's campaign — the handle chips. */
  accounts: { platform: string; username: string | null }[];
  videoCount: number;
  totalViews: number;
  basePay: number;
  bonusPay: number;
  cpmPay: number;
  /** The creator's payout TOTAL for this cycle (frozen or live per mode). */
  totalPay: number;
  payoutStatus: PayoutStatus;
  /** True when a persisted PayCycleEntry exists for this creator + cycle. */
  hasEntry: boolean;
}

export async function GET(_req: NextRequest, { params }: Params) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const { id: payCycleId } = await params;

  const payCycle = await prisma.payCycle.findUnique({
    where: { id: payCycleId },
    include: {
      // The campaign's CURRENT pay rate — fallback config for the live
      // breakdown (rows normally carry their own sync-time snapshots).
      campaign: {
        select: {
          id: true,
          paymentPerVideo: true,
          basePayMinViews: true,
          viewBonuses: true,
          viewBonusMode: true,
          cpmRate: true,
          cpmViewUnit: true,
          cpmCapViews: true,
          cpmTiers: true,
          cpmMode: true,
          cpmMinViews: true,
        },
      },
    },
  });

  // 404 on both "doesn't exist" and "not mine" — a brand probing foreign
  // cycle ids cannot distinguish the two (mirrors the matching guard).
  if (!payCycle || payCycle.brandId !== brandId!) {
    return NextResponse.json({ error: "Pay cycle not found" }, { status: 404 });
  }

  // Every creator in the brand's program — membership is the roster scope.
  const memberships = await prisma.brandMembership.findMany({
    where: { brandId: brandId! },
    include: {
      creator: { select: { id: true, name: true, image: true } },
    },
  });
  const creatorIds = memberships.map((m) => m.creatorId);

  const mode: "live" | "frozen" = payCycle.status === "OPEN" ? "live" : "frozen";

  const [accounts, entries, payments] = await Promise.all([
    // Handle chips: live accounts on THIS brand's campaign only — the same
    // no-IDOR scope as the videos route (cross-brand accounts never leak).
    creatorIds.length === 0
      ? []
      : prisma.connectedAccount.findMany({
          where: {
            userId: { in: creatorIds },
            campaignId: payCycle.campaignId,
            disconnectedAt: null,
          },
          select: { userId: true, platform: true, username: true },
          orderBy: { platform: "asc" },
        }),
    prisma.payCycleEntry.findMany({
      where: { payCycleId },
      select: {
        creatorId: true,
        videoCount: true,
        totalViews: true,
        basePay: true,
        bonusPay: true,
        cpmPay: true,
        totalPay: true,
      },
    }),
    prisma.payment.findMany({
      where: { payCycleId, brandId: brandId! },
      select: { creatorId: true, status: true },
    }),
  ]);

  const accountsByCreator = new Map<
    string,
    { platform: string; username: string | null }[]
  >();
  for (const acc of accounts) {
    const list = accountsByCreator.get(acc.userId) ?? [];
    accountsByCreator.set(acc.userId, [
      ...list,
      { platform: acc.platform, username: acc.username },
    ]);
  }

  const entryByCreator = new Map(entries.map((e) => [e.creatorId, e]));
  const paymentStatusByCreator = new Map(
    payments.map((p) => [p.creatorId, p.status]),
  );

  // Live mode: ONE windowed query for every member's posts, grouped per
  // creator, each group through the SHARED canonical breakdown builder (the
  // same code path as the windowed videos route — never re-implemented).
  // Window bounds mirror the cycle-entry contract: gte periodStart,
  // lt periodEnd (exclusive upper — a boundary post pays in ONE cycle only).
  const liveByCreator = new Map<
    string,
    ReturnType<typeof buildVideoEarningsBreakdown>
  >();
  if (mode === "live" && creatorIds.length > 0) {
    const platformPosts = await prisma.platformPost.findMany({
      where: {
        connectedAccount: {
          userId: { in: creatorIds },
          campaignId: payCycle.campaignId,
          disconnectedAt: null,
        },
        postedAt: { gte: payCycle.periodStart, lt: payCycle.periodEnd },
      },
      select: {
        id: true,
        platform: true,
        viewCount: true,
        mediaUrl: true,
        postedAt: true,
        excludeFromEarnings: true,
        markedIrrelevantAt: true,
        paymentPerVideoSnapshot: true,
        basePayMinViewsSnapshot: true,
        viewBonusesSnapshot: true,
        viewBonusModeSnapshot: true,
        cpmRateSnapshot: true,
        cpmViewUnitSnapshot: true,
        cpmCapViewsSnapshot: true,
        cpmTiersSnapshot: true,
        cpmModeSnapshot: true,
        cpmMinViewsSnapshot: true,
        manualEarningsOverride: true,
        unifiedVideoLink: { select: { unifiedVideoId: true } },
        connectedAccount: { select: { userId: true } },
      },
    });

    const postsByCreator = new Map<string, VideoEarningsPostRow[]>();
    for (const post of platformPosts) {
      const { connectedAccount, ...row } = post;
      const list = postsByCreator.get(connectedAccount.userId) ?? [];
      postsByCreator.set(connectedAccount.userId, [...list, row]);
    }

    for (const [creatorId, rows] of postsByCreator) {
      liveByCreator.set(
        creatorId,
        buildVideoEarningsBreakdown(payCycle.campaign, rows),
      );
    }
  }

  const resolvedImages = await Promise.all(
    memberships.map((m) => resolveDisplayImage(m.creator.image)),
  );

  const creators: RosterCreator[] = memberships.map((m, i) => {
    const entry = entryByCreator.get(m.creatorId);
    const base = {
      id: m.creator.id,
      name: m.creator.name,
      image: resolvedImages[i],
      accounts: accountsByCreator.get(m.creatorId) ?? [],
      payoutStatus: toPayoutStatus(paymentStatusByCreator.get(m.creatorId)),
      hasEntry: entry !== undefined,
    };

    if (mode === "frozen") {
      // CLOSED/PAID: the persisted entry IS the payout; no entry = $0.
      return {
        ...base,
        videoCount: entry?.videoCount ?? 0,
        totalViews: entry?.totalViews ?? 0,
        basePay: toNum(entry?.basePay),
        bonusPay: toNum(entry?.bonusPay),
        cpmPay: toNum(entry?.cpmPay),
        totalPay: toNum(entry?.totalPay),
      };
    }

    // OPEN: live canonical recompute over the cycle window. The breakdown's
    // bonus/cpm lines map 1:1 onto the entry columns (same aggregate helper).
    const live = liveByCreator.get(m.creatorId);
    return {
      ...base,
      videoCount: live
        ? live.videos.filter((v) => !v.excluded && !v.markedIrrelevant).length
        : 0,
      totalViews: live?.bonus.totalViews ?? 0,
      basePay: live?.bonus.basePay ?? 0,
      bonusPay: live?.bonus.amount ?? 0,
      cpmPay: live?.cpm.amount ?? 0,
      totalPay: live?.totalEarnings ?? 0,
    };
  });

  // Cycle payout desc, then name asc — the roster's display order.
  const sorted = [...creators].sort(
    (a, b) =>
      b.totalPay - a.totalPay ||
      (a.name ?? "").localeCompare(b.name ?? "", "en", {
        sensitivity: "base",
      }),
  );

  return NextResponse.json({
    cycle: {
      id: payCycle.id,
      status: payCycle.status,
      frequency: payCycle.frequency,
      periodStart: payCycle.periodStart.toISOString(),
      periodEnd: payCycle.periodEnd.toISOString(),
      campaignId: payCycle.campaignId,
    },
    mode,
    creators: sorted,
  });
}
