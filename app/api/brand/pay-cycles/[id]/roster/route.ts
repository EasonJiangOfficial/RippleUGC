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
  calculateLivePayCycleOwedEntries,
  payCycleEarningsCampaignSelect,
} from "@/lib/pay-cycle-service";
import { getStripeConnectEnabled } from "@/lib/site-settings";
import {
  derivePayoutChipStatus,
  type PayoutChipStatus,
} from "@/lib/stripe/payout-roster-status";
import {
  resolveRailFacts,
  type BrandRail,
  type RailFacts,
} from "@/lib/payout/rail-resolution";
import { parseWiseEmail } from "@/lib/payout/wise-eligibility";
import { decrypt } from "@/lib/encrypt";
import { groupLiveAccountCards } from "@/lib/accounts/collapse-live-cards";

type Params = { params: Promise<{ id: string }> };

interface RosterCreator {
  id: string;
  name: string | null;
  image: string | null;
  /**
   * Connected accounts on THIS brand's campaign — the handle chips, one per
   * COLLAPSED group. `id` is the usable credential (what the chip links to);
   * `refreshIds` is every live row the chip stands for and is what the
   * client-side "Refresh views" loop must post (POST
   * /api/brand/pay-cycles/[id]/refresh-views, one account at a time) — a
   * collapsed-away row still holds counted views and must stay refreshable.
   * Always non-empty, `refreshIds[0] === id`.
   */
  accounts: {
    id: string;
    platform: string;
    username: string | null;
    refreshIds: string[];
  }[];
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
  /**
   * Freshness watermark for this creator's counted views: the OLDEST (min)
   * PlatformPost.viewsSyncedAt across their in-lens accounts. null when the
   * creator has no in-lens posts, OR when any one of those accounts has never
   * been read — never a borrowed timestamp, so "not refreshed" in the UI means
   * exactly that. The payments-page snapshot flow renders "views last refreshed
   * ~X ago" from this and warns when it is stale (older than 6h), so a brand
   * can refresh before capturing.
   */
  viewsSyncedAt: string | null;
  /**
   * Stripe Connect payout-pipeline chip status. ONLY present when the Stripe
   * Connect admin toggle (SiteSettings.stripeConnectEnabled) is ON — omitted
   * entirely otherwise so the roster UI renders no Connect chip.
   *
   * Owner decision 2026-07-22: the UI no longer renders a blanket per-row
   * "Needs onboarding" pill from this — only pipeline states (funding/transfer/
   * paid/failed) render, and only for creators whose EFFECTIVE rail is Stripe.
   * The onboarding signal moved into `payoutRail.warning` below.
   */
  connectStatus?: PayoutChipStatus;
  /**
   * Per-creator payout rail + auto-payout resolution (owner feature 2026-07-22).
   * `warning` is the ONE actionable prerequisite problem for THIS creator's
   * effective rail, or null. Precedence: effective auto payout OFF → warning is
   * ALWAYS null (a manual-payout creator needs no provider onboarding).
   */
  payoutRail: {
    override: BrandRail | null;
    autoPayoutOverride: boolean | null;
    /**
     * The creator's OWN rail choice, exactly — no brand-level fallback (owner
     * ruling, 2026-07-23). null = "Not set": the UI renders an explicit
     * not-set state instead of an inherited default, and this creator is
     * ALWAYS in the manual bucket regardless of autoPayoutOverride.
     */
    effectiveRail: BrandRail | null;
    /** true ONLY when autoPayoutOverride === true — null/false both mean
     *  "not auto-paid" (fail-safe: an unset toggle can never move money). */
    effectiveAutoPayout: boolean;
    warning: PayoutRailWarning | null;
  };
  /**
   * The creator's OWN "how you get paid" choice, READ-ONLY on this surface
   * (owner directive, 2026-07-23 — "set on the creator side", not the
   * brand's). Distinct from `payoutRail` above: `payoutRail` is the
   * close-time AUTOMATIC-lane resolution (Stripe/Wise only, gates the auto
   * payout toggle); `payoutMethod` is the broader creator-facing identity
   * that also covers PayPal (which has no automatic lane — it rides the
   * existing manual Pay Now flow off CreatorPayoutInfo). Priority when
   * both a rail override and a CreatorPayoutInfo row exist: STRIPE_CONNECT
   * rail > WISE rail > CreatorPayoutInfo.method (covers PayPal, and a
   * legacy WISE identity saved before this field existed with no rail set).
   * `ready` = the CREATOR's own setup is complete for that method (Stripe
   * onboarding done / Wise email on file, same signal as WISE_NO_EMAIL below)
   * — independent of whether the BRAND'S side of that rail is ready (that's
   * `payoutRail.warning`).
   */
  payoutMethod: {
    kind: "STRIPE_CONNECT" | "PAYPAL" | "WISE" | null;
    ready: boolean;
  };
}

type PayoutRailWarning =
  | "STRIPE_UNAVAILABLE"
  | "STRIPE_NOT_ONBOARDED"
  | "WISE_UNAVAILABLE"
  | "WISE_NOT_CONNECTED"
  | "WISE_NO_EMAIL";

/**
 * The one actionable prerequisite warning for a creator's effective rail, or
 * null. No rail set at all ("Not set") short-circuits to null FIRST — there is
 * nothing to onboard into when no rail is chosen. Effective auto payout OFF
 * also short-circuits to null BEFORE any provider check (the creator doesn't
 * need to onboard into any payment platform).
 */
function derivePayoutRailWarning(args: {
  effectiveRail: BrandRail | null;
  effectiveAutoPayout: boolean;
  facts: RailFacts;
  brandWiseConnected: boolean;
  creatorHasWiseEmail: boolean;
  creatorConnectReady: boolean;
}): PayoutRailWarning | null {
  if (args.effectiveRail === null) return null;
  if (!args.effectiveAutoPayout) return null;
  if (args.effectiveRail === "WISE") {
    if (!args.facts.wiseLaneReady) {
      return args.brandWiseConnected ? "WISE_UNAVAILABLE" : "WISE_NOT_CONNECTED";
    }
    return args.creatorHasWiseEmail ? null : "WISE_NO_EMAIL";
  }
  // STRIPE_CONNECT
  if (!args.facts.connectLaneReady) return "STRIPE_UNAVAILABLE";
  return args.creatorConnectReady ? null : "STRIPE_NOT_ONBOARDED";
}

/**
 * Derive the creator-facing "how you get paid" method for the READ-ONLY
 * roster display. See the `payoutMethod` field doc on RosterCreator for the
 * priority order and what `ready` means.
 */
function derivePayoutMethod(args: {
  override: BrandRail | null;
  creatorInfoMethod: "PAYPAL" | "WISE" | null;
  creatorHasWiseDetails: boolean;
  creatorHasPaypalEmail: boolean;
  creatorConnectReady: boolean;
}): { kind: "STRIPE_CONNECT" | "PAYPAL" | "WISE" | null; ready: boolean } {
  if (args.override === "STRIPE_CONNECT") {
    return { kind: "STRIPE_CONNECT", ready: args.creatorConnectReady };
  }
  if (args.override === "WISE") {
    return { kind: "WISE", ready: args.creatorHasWiseDetails };
  }
  if (args.creatorInfoMethod === "PAYPAL") {
    return { kind: "PAYPAL", ready: args.creatorHasPaypalEmail };
  }
  if (args.creatorInfoMethod === "WISE") {
    // Legacy state: a Wise identity saved (old PayoutInfoCard) with no rail
    // override — still the creator's honest choice, just never auto-dispatched.
    return { kind: "WISE", ready: args.creatorHasWiseDetails };
  }
  return { kind: null, ready: false };
}

/** Best-effort decrypt of a CreatorPayoutInfo.details blob — corrupted/
 *  undecryptable details read as "no destination on file" (never eligible),
 *  never a 500. */
function safeDecryptPayoutDetails(
  encrypted: string,
): { paypalEmail?: string; wiseEmail?: string; wisePaymentLink?: string } {
  try {
    const parsed = JSON.parse(decrypt(encrypted)) as unknown;
    if (parsed && typeof parsed === "object") {
      return parsed as { paypalEmail?: string };
    }
  } catch {
    /* corrupted / undecryptable → treat as empty */
  }
  return {};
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
      campaign: { select: payCycleEarningsCampaignSelect },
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

  const [accounts, entries, payments, freshnessRows] = await Promise.all([
    // Handle chips: live accounts on THIS brand's campaign only — the same
    // no-IDOR scope as the videos route (cross-brand accounts never leak).
    creatorIds.length === 0
      ? []
      : prisma.connectedAccount.findMany({
          where: {
            userId: { in: creatorIds },
            campaign: { brandId: brandId! },
            disconnectedAt: null,
          },
          select: {
            id: true,
            userId: true,
            platform: true,
            username: true,
            // Credential fields so collapseLiveAccountCards can keep the
            // usable row when Outstand + Post for Me share a handle. The
            // chip `id` drives Refresh views, so the retired credential
            // must not win.
            provider: true,
            tokenExpiresAt: true,
            needsReauthAt: true,
          },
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
      select: {
        creatorId: true,
        status: true,
        // The provider transaction's funding marker — a Wise row left SENT with its
        // funding NEVER confirmed reads as PROCESSING, not PAID. Selected here so
        // this roster and the pay-cycles list derive "paid" from the SAME inputs
        // (lib/payout-status.ts).
        transaction: { select: { providerStatus: true } },
      },
    }),
    // View-freshness watermark per in-lens account: the MAX viewsSyncedAt of
    // that account's PlatformPosts. Grouped by account (Prisma can't group by a
    // relation field), then rolled up to the creator below. `updatedAt` is
    // deliberately NOT selected — see the roll-up.
    creatorIds.length === 0
      ? []
      : prisma.platformPost.groupBy({
          by: ["connectedAccountId"],
          where: {
            connectedAccount: {
              userId: { in: creatorIds },
              campaign: { brandId: brandId! },
              disconnectedAt: null,
            },
          },
          _max: { viewsSyncedAt: true },
        }),
  ]);

  // Collapse duplicate live rows (same platform + handle) to the usable
  // credential before painting chips. The surviving `id` is what the
  // payments-page refresh loop posts FIRST — but a collapsed group hides
  // rows, it does not retire them, so the chip carries `refreshIds`: every
  // live row behind it. Two things depend on that and BOTH broke when #1519
  // collapsed the list before using it:
  //   - the freshness roll-up below must see every account's watermark, or a
  //     hidden stale row silently vanishes from a min() and the roster reads
  //     FRESHER than its basis really is;
  //   - the Refresh views loop must post every id, or the hidden account can
  //     never be refreshed from this screen at all.
  const accountGroups = groupLiveAccountCards(accounts);

  const accountsByCreator = new Map<
    string,
    {
      id: string;
      platform: string;
      username: string | null;
      refreshIds: string[];
    }[]
  >();
  // accountId → creatorId, for rolling the per-account freshness up to
  // creators. Keyed on EVERY member id, not just the surviving chip's.
  const creatorByAccountId = new Map<string, string>();
  for (const { card: acc, memberIds } of accountGroups) {
    for (const id of memberIds) creatorByAccountId.set(id, acc.userId);
    const list = accountsByCreator.get(acc.userId) ?? [];
    accountsByCreator.set(acc.userId, [
      ...list,
      {
        id: acc.id,
        platform: acc.platform,
        username: acc.username,
        refreshIds: memberIds,
      },
    ]);
  }

  // Roll each account's freshness up to its creator. Two deliberate rules, both
  // of them about not lying to the human who reads this immediately before
  // approving a payout:
  //
  //   1. NO `?? updatedAt` FALLBACK. An account whose posts were never read has
  //      no sync time, and a post's unrelated write time is not one. Borrowing
  //      it printed "views synced 3h ago" over views nobody had ever fetched.
  //      A null reaches the UI as "not refreshed", which an approver can act on.
  //   2. OLDEST (min), NOT freshest (max) — and null the moment ANY in-lens
  //      account of theirs has no reading at all. The views a payout prices on
  //      are only as fresh as the stalest account feeding them, so one
  //      freshly-synced account must not vouch for the rest. This is the same
  //      min semantics the roster banner already applies across creators
  //      (components/brand/PaymentsCreatorRoster.tsx, computeRosterFreshness) —
  //      one value, one question, one answer.
  //
  // Accounts with no PlatformPost rows at all are absent from `freshnessRows`
  // and stay out of this: they contribute no counted views, so there is nothing
  // stale about them (the common never-read case is rows that DO exist —
  // track-published-post creates a PlatformPost without stamping viewsSyncedAt).
  const freshnessByCreator = new Map<string, Date>();
  const creatorsWithUnreadAccount = new Set<string>();
  for (const row of freshnessRows) {
    const creatorId = creatorByAccountId.get(row.connectedAccountId);
    if (!creatorId) continue;
    const syncedAt = row._max.viewsSyncedAt;
    if (!syncedAt) {
      creatorsWithUnreadAccount.add(creatorId);
      continue;
    }
    const existing = freshnessByCreator.get(creatorId);
    if (!existing || syncedAt.getTime() < existing.getTime()) {
      freshnessByCreator.set(creatorId, syncedAt);
    }
  }
  for (const creatorId of creatorsWithUnreadAccount) {
    freshnessByCreator.delete(creatorId);
  }

  const entryByCreator = new Map(entries.map((e) => [e.creatorId, e]));
  const paymentStatusByCreator = new Map(
    payments.map((p) => [p.creatorId, p.status]),
  );
  const providerStatusByCreator = new Map(
    payments.map((p) => [p.creatorId, p.transaction?.providerStatus ?? null]),
  );

  // Stripe Connect payout-pipeline chip — gated. When the flag is off we make
  // ZERO extra queries and attach no `connectStatus`, so the roster behaves
  // exactly as before the feature existed. When on, derive each creator's chip
  // from their ConnectedPayoutAccount + this cycle's funding batch + transfer.
  const connectByCreator = (await getStripeConnectEnabled())
    ? await buildConnectStatusByCreator({ payCycleId, creatorIds })
    : null;

  // Per-creator payout rail facts (owner feature 2026-07-22): the SAME lane
  // resolution the close uses, plus the per-creator prerequisite signals the
  // inline warnings need (Wise email on file, Connect account READY).
  const [railFacts, brandWiseIntegration] = await Promise.all([
    resolveRailFacts(brandId!),
    prisma.paymentIntegration.findFirst({
      where: { brandId: brandId!, provider: "WISE", status: "CONNECTED" },
      select: { id: true },
    }),
  ]);
  // Per-creator payout-identity rows (CreatorPayoutInfo): fetched unconditionally
  // (not gated on wiseLaneReady) because the read-only `payoutMethod` display
  // needs to know a creator's PayPal/Wise choice regardless of whether the
  // brand's Wise lane happens to be ready right now.
  //
  // Connect account READY probe stays gated on connectLaneReady (unchanged) —
  // the flag-OFF path must keep querying ZERO Connect models (existing tested
  // contract, "Stripe Connect flag OFF" suite). This means `payoutMethod.ready`
  // for a STRIPE_CONNECT creator reads false whenever the lane itself isn't
  // ready, same signal as `payoutRail.warning: STRIPE_UNAVAILABLE` — a
  // defensible reading of "ready" (ready to actually be paid this way), not a
  // gap: an onboarded creator whose lane later flips on becomes ready on the
  // very next roster read, nothing to reconcile.
  const [payoutInfos, readyAccounts] = await Promise.all([
    creatorIds.length > 0
      ? prisma.creatorPayoutInfo.findMany({
          where: { brandId: brandId!, creatorId: { in: creatorIds } },
          select: { creatorId: true, method: true, details: true },
        })
      : Promise.resolve([]),
    railFacts.connectLaneReady && creatorIds.length > 0
      ? prisma.connectedPayoutAccount.findMany({
          where: {
            userId: { in: creatorIds },
            status: "READY",
            payoutsEnabled: true,
            transfersActive: true,
          },
          select: { userId: true },
        })
      : Promise.resolve([]),
  ]);
  const wiseEmailByCreator = new Set(
    payoutInfos
      .filter((i) => i.method === "WISE" && parseWiseEmail(i.details))
      .map((i) => i.creatorId),
  );
  const paypalEmailByCreator = new Set(
    payoutInfos
      .filter(
        (i) =>
          i.method === "PAYPAL" &&
          Boolean(safeDecryptPayoutDetails(i.details).paypalEmail),
      )
      .map((i) => i.creatorId),
  );
  const payoutInfoMethodByCreator = new Map(
    payoutInfos.map((i) => [i.creatorId, i.method as "PAYPAL" | "WISE"]),
  );
  const connectReadyCreators = new Set(readyAccounts.map((a) => a.userId));

  // Live mode: ONE windowed query for every member's posts, grouped per
  // creator, each group through the SHARED canonical breakdown builder (the
  // same code path as the windowed videos route — never re-implemented).
  // Window bounds mirror the cycle-entry contract: gte periodStart,
  // lt periodEnd (exclusive upper — a boundary post pays in ONE cycle only).
  const liveByCreator =
    mode === "live"
      ? await calculateLivePayCycleOwedEntries({
          brandId: brandId!,
          periodStart: payCycle.periodStart,
          periodEnd: payCycle.periodEnd,
          campaign: payCycle.campaign,
          creatorIds,
          campaignId: payCycle.campaignId,
          payCycleId: payCycle.id,
        })
      : new Map();

  const resolvedImages = await Promise.all(
    memberships.map((m) => resolveDisplayImage(m.creator.image)),
  );

  const creators: RosterCreator[] = memberships.map((m, i) => {
    const entry = entryByCreator.get(m.creatorId);
    const fresh = freshnessByCreator.get(m.creatorId);
    // Per-creator payout resolution: the creator's OWN setting, exactly — no
    // brand-level fallback (owner ruling, 2026-07-23). null rail = "Not set"
    // (always manual); auto payout is true ONLY when explicitly true.
    const override = m.payoutRailOverride ?? null;
    const autoPayoutOverride = m.autoPayoutOverride ?? null;
    const effectiveRail = override;
    const effectiveAutoPayout = autoPayoutOverride === true;
    const base = {
      id: m.creator.id,
      name: m.creator.name,
      image: resolvedImages[i],
      accounts: accountsByCreator.get(m.creatorId) ?? [],
      payoutStatus: toPayoutStatus(
        paymentStatusByCreator.get(m.creatorId),
        providerStatusByCreator.get(m.creatorId),
      ),
      hasEntry: entry !== undefined,
      viewsSyncedAt: fresh ? fresh.toISOString() : null,
      ...(connectByCreator
        ? { connectStatus: connectByCreator.get(m.creatorId) }
        : {}),
      payoutRail: {
        override,
        autoPayoutOverride,
        effectiveRail,
        effectiveAutoPayout,
        warning: derivePayoutRailWarning({
          effectiveRail,
          effectiveAutoPayout,
          facts: railFacts,
          brandWiseConnected: brandWiseIntegration !== null,
          creatorHasWiseEmail: wiseEmailByCreator.has(m.creatorId),
          creatorConnectReady: connectReadyCreators.has(m.creatorId),
        }),
      },
      payoutMethod: derivePayoutMethod({
        override,
        creatorInfoMethod: payoutInfoMethodByCreator.get(m.creatorId) ?? null,
        creatorHasWiseDetails: wiseEmailByCreator.has(m.creatorId),
        creatorHasPaypalEmail: paypalEmailByCreator.has(m.creatorId),
        creatorConnectReady: connectReadyCreators.has(m.creatorId),
      }),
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
      videoCount: live?.videoCount ?? 0,
      totalViews: live?.totalViews ?? 0,
      basePay: live?.basePay ?? 0,
      bonusPay: live?.bonusPay ?? 0,
      cpmPay: live?.cpmPay ?? 0,
      totalPay: live?.totalPay ?? 0,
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

/**
 * Build a creatorId → Connect chip-status map for ONE cycle (flag-on path
 * only). Pulls the cycle's funding batch (shared across all creators), every
 * member's ConnectedPayoutAccount status, and this cycle's per-creator
 * PayoutTransfer rows, then runs each creator through the pure chip deriver.
 */
async function buildConnectStatusByCreator(args: {
  payCycleId: string;
  creatorIds: string[];
}): Promise<Map<string, PayoutChipStatus>> {
  const { payCycleId, creatorIds } = args;
  const result = new Map<string, PayoutChipStatus>();
  if (creatorIds.length === 0) return result;

  const [funding, accountRows, transferRows] = await Promise.all([
    prisma.payCycleFunding.findUnique({
      where: { payCycleId },
      select: { status: true },
    }),
    prisma.connectedPayoutAccount.findMany({
      where: { userId: { in: creatorIds } },
      select: { userId: true, status: true },
    }),
    prisma.payoutTransfer.findMany({
      where: { payCycleId, userId: { in: creatorIds } },
      select: { userId: true, transferStatus: true, payoutStatus: true },
    }),
  ]);

  const accountByCreator = new Map(accountRows.map((a) => [a.userId, a.status]));
  const transferByCreator = new Map(transferRows.map((t) => [t.userId, t]));

  for (const creatorId of creatorIds) {
    const transfer = transferByCreator.get(creatorId);
    result.set(
      creatorId,
      derivePayoutChipStatus({
        accountStatus: accountByCreator.get(creatorId) ?? null,
        fundingStatus: funding?.status ?? null,
        transferStatus: transfer?.transferStatus ?? null,
        payoutBankStatus: transfer?.payoutStatus ?? null,
      }),
    );
  }

  return result;
}
