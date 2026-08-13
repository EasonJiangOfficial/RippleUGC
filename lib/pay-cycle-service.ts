import { prisma } from "@/lib/prisma";
import {
  Prisma,
  type PayCycle,
  type PayCycleMaturitySettlement,
  type PayCycleMaturityPayment,
} from "@prisma/client";
import { getOrCreateBrandCampaign } from "@/lib/brand-campaign";
import {
  nextAutoCycleWindow,
  type PayCycleCreateFrequency,
  type AutoPayCycleFrequency,
} from "@/lib/pay-cycle-dates";
import { toNum, toNumOrNull, roundCents } from "@/lib/money";
import {
  resolveRowRate,
  computeAggregatePay,
  resolveViewAggregationMode,
  groupPayViews,
  type ViewBonus,
  type FallbackRate,
  type AggregateVideoInput,
  type AggregatePayResult,
} from "@/lib/pay-aggregate";
import { sanitizeCpmTiers, type CpmTier } from "@/lib/pay-cpm";
import { pickPreferredOverrideRow } from "@/lib/override-source";
import {
  type VideoEarningsCampaign,
  type VideoEarningsPostRow,
} from "@/lib/video-earnings";
import {
  getStripeConnectEnabled,
  getWisePayoutsEnabled,
  getSiteSettings,
} from "@/lib/site-settings";
import {
  resolveCyclePayoutMode,
  resolveMaturityWindowDays,
} from "@/lib/pay-cycle-maturity";
import { resolveEffectivePayoutGate } from "@/lib/payout/launch-gate";
import { brandHasUsableConnectFundingSource } from "@/lib/stripe/connect-funding";
import {
  computeFundingPlan,
  CONNECT_PAYMENT_PROVIDER,
  type FundingBreakdown,
} from "@/lib/stripe/connect-payouts-worker";
import {
  previewWiseEligibilitySplit,
  wiseEligibleSetDigest,
  type WiseEligibilitySplit,
} from "@/lib/payout/wise-eligibility";
import { WISE_PAYMENT_PROVIDER } from "@/lib/payout/wise-batch-queue";
import {
  dispatchPayoutIntent,
  PayoutDispatchError,
  type PayoutDispatchRoute,
} from "@/lib/payout/payout-dispatch";
import {
  resolveRailFacts,
  loadRailOverrides,
  partitionCreatorsByRail,
  deriveCycleRoute,
  type RailPartition,
} from "@/lib/payout/rail-resolution";
import { acquirePayCycleBoundaryLock } from "@/lib/pay-cycle-boundary-lock";
import { isSettled } from "@/lib/payout-status";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import {
  evaluateEscrowCloseGate,
  computeOwedCents,
  computePayoutDestinationDigest,
  resolveConnectLaneCreatorIds,
  releasePayCycleReservation,
  EscrowEraMismatchError,
  evaluateMaturityWaveGate,
  type MaturitySettlementGateResult,
} from "@/lib/escrow/cycle-close";
import {
  DuplicateMaturityLedgerEntryError,
  postMaturityPayoutLedgerEntryInTx,
} from "@/lib/escrow/maturity-reservation";

export const payCycleEarningsCampaignSelect = {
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
  tierEvaluationMode: true,
  // Stack 2: cross-platform view aggregation policy + per-creator retainer.
  viewAggregationMode: true,
  retainerEnabled: true,
  retainerAmount: true,
  // One-time flat rate (read from the CYCLE's campaign only — see
  // activeFlatRateAmount).
  flatRateEnabled: true,
  flatRateAmount: true,
} as const;

/**
 * The SHARED PlatformPost projection every pay-cycle read uses — the in-window
 * selector (`selectEligiblePayCyclePosts`), the full-group sibling fetch
 * (`selectPayCycleVideoGroupRows`), and the cutover guard. Extracted so every
 * read returns a byte-identical row shape: a video group's members must be
 * interchangeable regardless of which query surfaced them.
 *
 * `scheduledPostTarget.scheduledPostId` (fix round 2) is the parent
 * ScheduledPost of a PlatformPost that RippleUGC's own publish path minted
 * (PlatformPost → PostTarget → ScheduledPost). It underpins the canonical pay
 * IDENTITY (see `canonicalPayGroupKey`): the unlinked cross-platform rows of ONE
 * scheduled post — which carry no UnifiedVideoLink yet because the async
 * cross-platform matcher may lag — still collapse to ONE paid video via the
 * `s:` identity, exactly as the pre-native-seam close did when it grouped by
 * ScheduledPost.id. Native (feed-synced) posts have no target, so this is null
 * for them and they keep their standalone `p:` identity.
 */
const payCyclePostSelect = {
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
  tierEvaluationModeSnapshot: true,
  manualEarningsOverride: true,
  // Override attribution: a BRAND-set override outranks a SELF/legacy one when a
  // matched group carries more than one, so the pay never pays a creator's rival
  // amount over the brand's decision (money-safety, identical on preview + close).
  overrideSource: true,
  unifiedVideoLink: { select: { unifiedVideoId: true } },
  scheduledPostTarget: { select: { scheduledPostId: true } },
  connectedAccount: {
    select: {
      userId: true,
      campaign: { select: payCycleEarningsCampaignSelect },
    },
  },
} as const;

type BrandScopedVideoEarningsPostRow = VideoEarningsPostRow & {
  // The parent ScheduledPost (via PostTarget) when RippleUGC's publish path
  // minted this row; null for feed-synced native posts. Drives the `s:` pay
  // identity (fix round 2).
  scheduledPostTarget: { scheduledPostId: string } | null;
  connectedAccount: {
    userId: string;
    campaign: VideoEarningsCampaign | null;
  };
};

export interface LivePayCycleOwedEntry {
  creatorId: string;
  videoCount: number;
  totalViews: number;
  basePay: number;
  bonusPay: number;
  cpmPay: number;
  /** Per-cycle retainer (stack 2) — own line, additive on totalPay. */
  retainerPay: number;
  /** One-time flat rate — own line, additive on totalPay, paid at most once. */
  flatRatePay: number;
  totalPay: number;
}

/**
 * MONEY SEAM — pay native posts at close. The IN-WINDOW eligible-posts read,
 * shared (via `selectPayCycleVideoGroupRows`) by BOTH the live-owed preview
 * (`calculateLivePayCycleOwedEntries`) and the authoritative close
 * (`computePayCycleEntryValues`/`calculatePayCycleEntries`), so a creator can
 * never see an owed amount in the preview that the close won't pay.
 *
 * Returns every PlatformPost on an account ATTACHED to one of the brand's
 * campaigns (connectedAccount.campaign.brandId === brandId), still connected
 * (disconnectedAt: null), whose `postedAt` falls in [periodStart, periodEnd)
 * (upper bound EXCLUSIVE — a post at exactly `periodEnd` belongs to the next
 * cycle, whose periodStart equals this periodEnd).
 *
 * Fix round 2 (MED-3): this read is ALWAYS the full brand-scoped map — it takes
 * NO `creatorIds`. Roster scoping is a DISPLAY concern applied to the RESULT
 * (see `calculateLivePayCycleOwedEntries`), never to the money computation, so
 * the preview and close feed literally identical inputs into the aggregate.
 *
 * Crucially this INCLUDES PFM-feed-synced NATIVE posts — a PlatformPost that has
 * no ScheduledPost of its own. A native-only creator (zero ScheduledPosts, real
 * PlatformPosts on an attached account) is a first-class payee. Because the set
 * is keyed on PlatformPost IDENTITY, a post that ALSO originated from a
 * published ScheduledPost is counted EXACTLY ONCE — there is no union of two
 * reads to double-count (HARD REQ 1).
 *
 * `db` defaults to the module `prisma`; the close passes its transaction client
 * (`tx`) so this read runs INSIDE the boundary-locked close transaction. What
 * that lock actually buys (fix round 2 comment correction): it serialises this
 * close against a concurrent CLOSE / capture-extend / auto-create on the SAME
 * campaign (the boundary movers) — NOT against ordinary metric writers (PFM
 * hourly / Apify 6h), which do NOT take the lock. Torn-read safety comes from
 * this being a SINGLE `findMany` statement: under READ COMMITTED a lone SELECT
 * sees one consistent snapshot, so a metric write lands wholly before or wholly
 * after it and can never tear it (HARD REQ 2).
 */
export async function selectEligiblePayCyclePosts(params: {
  brandId: string;
  periodStart: Date;
  periodEnd: Date;
  db?: Prisma.TransactionClient;
}): Promise<BrandScopedVideoEarningsPostRow[]> {
  const db = params.db ?? prisma;
  return db.platformPost.findMany({
    where: {
      connectedAccount: {
        // Attachment is via the ACCOUNT's campaign (connectedAccount.campaign).
        // A native post's account is attached to a brand campaign exactly like a
        // scheduled post's — the earning eligibility is the account attachment,
        // never whether the platform posted the content.
        campaign: { brandId: params.brandId },
        // Detachment semantics (HARD REQ 4): an account DISCONNECTED from the
        // campaign before close drops out of BOTH paths — the read filters
        // disconnectedAt: null, exactly as the preview always has.
        disconnectedAt: null,
      },
      postedAt: { gte: params.periodStart, lt: params.periodEnd },
    },
    select: payCyclePostSelect,
    orderBy: { postedAt: "desc" },
  });
}

/**
 * The canonical pay IDENTITY of a PlatformPost row (fix round 2, HIGH-1). ONE
 * real-world video maps to ONE key, so every surface that groups by it pays that
 * video exactly once:
 *   1. `u:${unifiedVideoId}` — the cross-platform matcher already linked this
 *      post into a UnifiedVideo (the strongest signal; spans platforms).
 *   2. `s:${scheduledPostId}` — else, this post descends from a ScheduledPost
 *      target. Its unlinked cross-platform siblings (the matcher may not have
 *      run yet) share this key, so they collapse to ONE video exactly as the
 *      pre-native-seam close did by grouping on ScheduledPost.id. The round-1
 *      fallback `s:${platformPost.id}` LOST this collapse and paid each such
 *      sibling as a separate video (HIGH-1) — this restores it.
 *   3. `p:${platformPost.id}` — a genuinely standalone native post (no link, no
 *      scheduled parent) keeps its own identity.
 */
function canonicalPayGroupKey(row: BrandScopedVideoEarningsPostRow): string {
  const uvid = row.unifiedVideoLink?.unifiedVideoId ?? null;
  if (uvid) return `u:${uvid}`;
  const scheduledPostId = row.scheduledPostTarget?.scheduledPostId ?? null;
  if (scheduledPostId) return `s:${scheduledPostId}`;
  return `p:${row.id}`;
}

/**
 * EVERY identity token a video group could EVER canonicalise to — the payload of
 * the durable pay claim (`PayCycleVideoClaim`), and the set a later cycle
 * matches against.
 *
 * This is NOT a second identity scheme. It is exactly the three tiers
 * `canonicalPayGroupKey` chooses between (u:/s:/p:), collected for EVERY member
 * of the group instead of only the winning tier of one row.
 *
 * WHY (the single hardest correctness point in the claim design) — A VIDEO'S
 * CANONICAL TIER CHANGES OVER TIME. A standalone native post paid under
 * `p:<platformPostId>` can be linked into a UnifiedVideo tomorrow (the async
 * cross-platform matcher runs long after the post is scraped) and re-present as
 * `u:<unifiedVideoId>`; a claimed `u:` video can be UNLINKED and fall back to
 * `p:`; an `s:` group gains a link and becomes `u:`. Comparing only the
 * canonical key across cycles therefore MISSES the claim and pays the same video
 * a second time — the precise double count the owner's ruling forbids.
 *
 * Recording (and matching on) every constituent token closes all of those,
 * because `selectPayCycleVideoGroupRows` always pulls a group's FULL membership:
 *   • claimed `p:X`, later linked  → the `u:U` group still CONTAINS post X, so
 *     its token set still contains `p:X` and the claim is found;
 *   • claimed `u:U` {X,Y}, later unlinked → the surviving `p:X` / `p:Y` groups
 *     were both claimed under U's token set;
 *   • claimed `s:S`, later linked  → the `u:U` group contains S's posts, whose
 *     tokens include `s:S` and `p:<each>`.
 *
 * ponytail: matching is all-or-nothing per group — one claimed token blocks the
 * WHOLE group, so a video that later merges with a genuinely unpaid one is
 * blocked rather than part-paid. That is the fail direction the ruling asks for
 * (never double count); if a brand ever needs the unpaid half, the fix is a
 * manual adjustment, not a partial-claim model.
 */
function payGroupIdentityKeys(
  rows: readonly BrandScopedVideoEarningsPostRow[],
): string[] {
  const keys = new Set<string>();
  for (const row of rows) {
    const uvid = row.unifiedVideoLink?.unifiedVideoId ?? null;
    if (uvid) keys.add(`u:${uvid}`);
    const scheduledPostId = row.scheduledPostTarget?.scheduledPostId ?? null;
    if (scheduledPostId) keys.add(`s:${scheduledPostId}`);
    keys.add(`p:${row.id}`);
  }
  return [...keys];
}

/**
 * ONE-CYCLE-PER-GROUP assignment (fix round 2, HIGH-2) — the SHARED resolver both
 * the preview and the close run, so their inputs are identical BY CONSTRUCTION.
 *
 * Round 1 windowed the raw PlatformPost rows and THEN grouped, so a linked video
 * whose member posts straddle a cycle boundary was paid in BOTH cycles (each
 * cycle saw one of its members in-window and had no cross-cycle claim). This
 * resolver windows at the VIDEO level instead:
 *
 *   1. Read the in-window rows (`selectEligiblePayCyclePosts`).
 *   2. Collect the linked (unifiedVideoId) and scheduled-parent (scheduledPostId)
 *      keys those rows carry, and fetch the FULL membership of each such group —
 *      brand-scoped + connected, but with NO postedAt filter, so out-of-window
 *      siblings are pulled in too. (No keys ⇒ no second query: pure-native /
 *      standalone cycles issue exactly ONE read.)
 *   3. Merge + dedup by PlatformPost id.
 *   4. Group by `canonicalPayGroupKey`; a group's CANONICAL TIMESTAMP is the
 *      EARLIEST member `postedAt`. The group is eligible ONLY in the cycle whose
 *      [periodStart, periodEnd) window contains that canonical timestamp — every
 *      other cycle DROPS it. So a straddling video pays exactly once, in the
 *      cycle of its earliest member, and that cycle aggregates ALL its members'
 *      views (in-window and out).
 *
 * A standalone `p:` group has a single member, so its canonical timestamp is its
 * own in-window postedAt and it is always kept — byte-identical to the pre-fix
 * behaviour for native/standalone posts.
 *
 * `db` defaults to `prisma`; the close threads its `tx` so both reads run inside
 * the boundary-locked transaction.
 */
async function selectPayCycleVideoGroupRows(params: {
  brandId: string;
  periodStart: Date;
  periodEnd: Date;
  db?: Prisma.TransactionClient;
  /**
   * The pay cycle these rows are being resolved FOR. Two jobs, both required:
   *
   *   1. it scopes the ALREADY-PAID exclusion below to claims written by OTHER
   *      cycles, and
   *   2. it therefore keeps a CLOSED cycle recomputable. `closePayCycle` writes
   *      this cycle's own claims in its transaction; without the self-exclusion
   *      every later recompute of that same cycle (the maturity-settlement delta
   *      calls `computePayCycleEntryValues` on CLOSED cycles) would find all of
   *      its videos "already claimed", return $0, and compute a catastrophic
   *      negative settlement delta.
   *
   * Omitted (legacy/test callers that don't say which cycle they are previewing)
   * ⇒ ALL claims apply, which is the honest fail-closed answer for an unknown
   * cycle.
   */
  forPayCycleId?: string;
}): Promise<BrandScopedVideoEarningsPostRow[]> {
  const db = params.db ?? prisma;
  const inWindow = await selectEligiblePayCyclePosts(params);
  if (inWindow.length === 0) return [];

  // Collect the group keys the in-window rows belong to, so we can pull each
  // group's FULL membership (including out-of-window siblings) for a correct
  // canonical timestamp + view aggregate.
  const unifiedVideoIds = new Set<string>();
  const scheduledPostIds = new Set<string>();
  for (const row of inWindow) {
    const uvid = row.unifiedVideoLink?.unifiedVideoId;
    if (uvid) unifiedVideoIds.add(uvid);
    const schedId = row.scheduledPostTarget?.scheduledPostId;
    if (schedId) scheduledPostIds.add(schedId);
  }

  const orClauses: Prisma.PlatformPostWhereInput[] = [];
  if (unifiedVideoIds.size > 0) {
    orClauses.push({
      unifiedVideoLink: { unifiedVideoId: { in: [...unifiedVideoIds] } },
    });
  }
  if (scheduledPostIds.size > 0) {
    orClauses.push({
      scheduledPostTarget: { scheduledPostId: { in: [...scheduledPostIds] } },
    });
  }

  const byId = new Map<string, BrandScopedVideoEarningsPostRow>();
  for (const row of inWindow) byId.set(row.id, row);

  if (orClauses.length > 0) {
    // The full-group read: SAME brand attachment + detachment filter as the
    // in-window selector (so a cross-brand sibling never enters this brand's
    // computation), but NO postedAt filter — that is the whole point, we need
    // the straddling siblings the window would otherwise hide.
    const siblings = await db.platformPost.findMany({
      where: {
        connectedAccount: {
          campaign: { brandId: params.brandId },
          disconnectedAt: null,
        },
        OR: orClauses,
      },
      select: payCyclePostSelect,
    });
    for (const row of siblings) byId.set(row.id, row);
  }

  // Group by canonical identity, keep only the groups this cycle owns.
  const groups = new Map<string, BrandScopedVideoEarningsPostRow[]>();
  for (const row of byId.values()) {
    const key = canonicalPayGroupKey(row);
    const list = groups.get(key);
    if (list) list.push(row);
    else groups.set(key, [row]);
  }

  const windowed: BrandScopedVideoEarningsPostRow[][] = [];
  for (const rows of groups.values()) {
    let canonicalTs = rows[0].postedAt;
    for (const row of rows) {
      if (row.postedAt < canonicalTs) canonicalTs = row.postedAt;
    }
    // Eligible ONLY in the cycle whose window contains the canonical timestamp
    // (exclusive upper bound — a boundary timestamp belongs to the next cycle).
    if (canonicalTs >= params.periodStart && canonicalTs < params.periodEnd) {
      windowed.push(rows);
    }
  }
  if (windowed.length === 0) return [];

  // ─── ALREADY-PAID EXCLUSION (owner ruling 2026-08-13) ──────────────────────
  // A video whose identity a PRIOR cycle locked in at close is never payable
  // again — "no matter if the vid and accounts are unlinked in the future,
  // there shouldnt be double counting". The window assignment above is derived
  // from LIVE linkage and so cannot carry that on its own: unlink a paid
  // multi-platform video and its members split into `p:` groups with their own
  // (later) canonical timestamps, which lands them in a future cycle's window.
  // The durable claim is what survives that; matching on the group's FULL token
  // set (see payGroupIdentityKeys) is what survives a tier change.
  //
  // ONE extra read per resolve, and the shared resolver is the ONLY place it
  // lives — so the preview, the roster, the snapshot and the close all exclude
  // exactly the same groups BY CONSTRUCTION (preview == close, the invariant
  // this whole seam is built on).
  const tokensByGroup = windowed.map((rows) => payGroupIdentityKeys(rows));
  const claimRows = await db.payCycleVideoClaim.findMany({
    where: {
      brandId: params.brandId,
      identityKey: { in: [...new Set(tokensByGroup.flat())] },
      ...(params.forPayCycleId
        ? { NOT: { payCycleId: params.forPayCycleId } }
        : {}),
    },
    select: { identityKey: true },
  });
  const claimed = new Set(claimRows.map((c) => c.identityKey));

  const kept: BrandScopedVideoEarningsPostRow[] = [];
  windowed.forEach((rows, i) => {
    if (claimed.size > 0 && tokensByGroup[i].some((k) => claimed.has(k))) return;
    for (const row of rows) kept.push(row);
  });
  return kept;
}

/**
 * Write the durable pay claims for a closing cycle — the owner ruling's
 * "locked in" step. Called ONLY from `closePayCycle`, INSIDE its transaction and
 * under the boundary lock, so the claims commit with the payout or not at all.
 *
 * Claims EVERY group the close resolved, not only the ones that produced money.
 * A $0 group (all views below the base-pay floor, excluded, marked irrelevant)
 * is still a video this cycle's window OWNED and evaluated; leaving it unclaimed
 * would let a later unlink re-window it into a future cycle and pay it there —
 * the same double count by a quieter route.
 *
 * NO `skipDuplicates`. The exclusion in `selectPayCycleVideoGroupRows` already
 * removed every claimed identity from `resolvedRows`, so a unique violation here
 * means a concurrent close claimed one between our resolve and our write (the
 * boundary lock serialises closes per CAMPAIGN, not per BRAND). P2002 then
 * aborts the transaction — entries rolled back, no Payment minted, no money
 * moved. That fail-closed outcome is the point of putting the guard in the
 * database; swallowing the conflict would silently permit the double pay.
 */
async function recordPayCycleVideoClaims(
  tx: Prisma.TransactionClient,
  brandId: string,
  payCycleId: string,
  resolvedRows: readonly BrandScopedVideoEarningsPostRow[],
): Promise<void> {
  // The union over all groups equals the union over all rows, so no regrouping
  // is needed — and the Set means a token shared by two groups (a scheduled
  // parent with one linked and one unlinked target) is written exactly once.
  const identityKeys = payGroupIdentityKeys(resolvedRows);
  if (identityKeys.length === 0) return;
  await tx.payCycleVideoClaim.createMany({
    data: identityKeys.map((identityKey) => ({
      brandId,
      payCycleId,
      identityKey,
    })),
  });
}

/**
 * The campaign's active retainer amount as a Decimal, or null when the
 * retainer lane is off (disabled, unset, or non-positive). Shared by the
 * live-owed preview and the persisting compute core so the two can never
 * disagree about when the lane is active.
 */
function activeRetainerAmount(
  campaign:
    | Pick<VideoEarningsCampaign, "retainerEnabled" | "retainerAmount">
    | null
    | undefined,
): Prisma.Decimal | null {
  // `?.`: defensive for partially-mocked campaigns in tests / legacy row
  // shapes minted before the retainer columns — absent config = lane off.
  if (campaign?.retainerEnabled !== true) return null;
  const amount = toNum(campaign.retainerAmount ?? null);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return new Prisma.Decimal(amount).toDecimalPlaces(
    2,
    Prisma.Decimal.ROUND_HALF_UP,
  );
}

/**
 * The campaign's active ONE-TIME flat-rate amount as a Decimal, or null when
 * the lane is off (disabled, unset, or non-positive). Deliberately the exact
 * shape of `activeRetainerAmount` above — the two lanes differ ONLY in
 * cadence, and that difference lives entirely in the claim check below, never
 * in the amount resolution.
 *
 * This resolves the CONFIG only. It says nothing about whether a given creator
 * is still OWED the flat rate; `flatRateSpentByAnotherCycle` answers that.
 */
function activeFlatRateAmount(
  campaign:
    | Pick<VideoEarningsCampaign, "flatRateEnabled" | "flatRateAmount">
    | null
    | undefined,
): Prisma.Decimal | null {
  // `?.`: defensive for partially-mocked campaigns in tests / legacy row
  // shapes minted before the flat-rate columns — absent config = lane off.
  if (campaign?.flatRateEnabled !== true) return null;
  const amount = toNum(campaign.flatRateAmount ?? null);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return new Prisma.Decimal(amount).toDecimalPlaces(
    2,
    Prisma.Decimal.ROUND_HALF_UP,
  );
}

/**
 * ONCE-ONLY, read side. Returns the set of creator ids whose campaign flat rate
 * has already been SPENT by some pay cycle OTHER than `payCycleId`.
 *
 * The `payCycleId` exclusion is what makes recomputation idempotent rather than
 * merely non-repeating, and it is load-bearing in three places:
 *
 *   1. `closePayCycle` on a HELD cycle. A first close attempt can COMMIT with
 *      status HELD (insufficient escrow) after having written the claims. The
 *      retry recomputes; without this exclusion the lane would vanish from the
 *      recompute and the cycle would close paying LESS than it was held for.
 *   2. The capture-anchored snapshot recompute (app/api/brand/pay-cycles/[id]/
 *      snapshot), which re-runs `calculatePayCycleEntries` on an existing cycle.
 *   3. `computeMaturitySettlementDelta`, which re-runs this whole compute core
 *      against an ALREADY-CLOSED cycle and DIFFS the result against the
 *      persisted `PayCycleEntry.totalPay`. If the flat rate dropped out of the
 *      recompute, `current` would sit one flat rate BELOW `persisted`, and the
 *      floored-at-0 delta would silently swallow a genuine bonus/CPM top-up the
 *      creator had actually earned in the maturity window.
 *
 * A claim belonging to THIS cycle therefore still pays; a claim belonging to
 * any other cycle does not.
 */
async function flatRateSpentByAnotherCycle(
  db: Prisma.TransactionClient,
  campaignId: string,
  payCycleId: string,
): Promise<Set<string>> {
  const claims = await db.campaignFlatRateClaim.findMany({
    where: { campaignId, payCycleId: { not: payCycleId } },
    select: { creatorId: true },
  });
  return new Set(claims.map((c) => c.creatorId));
}

/** The campaign's CURRENT rate as the fallback for snapshot-less legacy rows. */
function fallbackRateFromCampaign(campaign: VideoEarningsCampaign): FallbackRate {
  return {
    paymentPerVideo: toNum(campaign.paymentPerVideo),
    basePayMinViews: campaign.basePayMinViews,
    viewBonuses: (campaign.viewBonuses as ViewBonus[] | null) ?? [],
    viewBonusMode: campaign.viewBonusMode,
    cpmRatePerUnit: toNumOrNull(campaign.cpmRate ?? null),
    cpmViewUnit: campaign.cpmViewUnit ?? 1000,
    cpmCapViews: campaign.cpmCapViews ?? null,
    cpmTiers: sanitizeCpmTiers((campaign.cpmTiers as CpmTier[] | null) ?? null),
    cpmMode: campaign.cpmMode ?? "ADD",
    cpmMinViews: campaign.cpmMinViews ?? null,
    tierEvaluationMode: campaign.tierEvaluationMode ?? "PER_VIDEO",
  };
}

/**
 * Reduce ONE creator's eligible PlatformPost rows to their canonical pay
 * aggregate via the SHARED `computeAggregatePay` (lib/pay-aggregate) — the SINGLE
 * source of truth the brand ledger also uses. LINEAR in the creator's post count:
 * it groups by cross-platform video, collapses each group to its best (most-viewed)
 * platform, and runs the aggregate ONCE.
 *
 * This is the exact grouping + AggregateVideoInput construction that
 * `buildVideoEarningsBreakdown` runs for its aggregate lines, so the preview and
 * the pay cycle produce IDENTICAL creator totals — WITHOUT the per-video display
 * attribution (`alignRevenueWithAggregate`) that the breakdown adds for the UI and
 * that made a per-group re-aggregation O(videos²) per creator. The pay cycle needs
 * only the creator-level aggregate, so it must not pay that quadratic cost inside
 * the boundary-locked close transaction.
 */
function aggregateCreatorPay(
  posts: BrandScopedVideoEarningsPostRow[],
  campaign: VideoEarningsCampaign,
): AggregatePayResult {
  // Group by the CANONICAL pay identity (fix round 2): a linked cross-platform
  // video (u:) is ONE video paid once; the unlinked cross-platform rows of ONE
  // ScheduledPost (s:) collapse to ONE video the same way; a standalone native
  // post (p:) keeps its own identity. This is the SAME key the video-group
  // resolver used to window, so the two groupings can never disagree.
  const groups = new Map<string, BrandScopedVideoEarningsPostRow[]>();
  for (const row of posts) {
    const key = canonicalPayGroupKey(row);
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }

  const videoInputs: AggregateVideoInput[] = [];
  for (const [, rows] of groups) {
    // Best (most-viewed) platform drives the pay structure; equal-view ties break
    // on the stable PlatformPost id so `best` is deterministic across surfaces (F3).
    const best = rows.reduce((a, b) =>
      b.viewCount > a.viewCount || (b.viewCount === a.viewCount && b.id > a.id)
        ? b
        : a,
    );
    videoInputs.push({
      // Stack 2 (merged from main): the PAYABLE views — best-platform max under
      // HIGHEST (byte-identical to the historical rule this seam was written
      // against), the group's platform SUM under COMBINED. The best row still
      // supplies rate / override / postedAt / dealKey; only the VIEWS number
      // changes. Resolved from the SAME campaign chain as the rate fallback, so
      // this shared helper honours the campaign's counting policy exactly as
      // buildVideoEarningsBreakdown (preview) and main's pre-merge close both
      // did. Dropping it would silently regress every COMBINED-mode brand back
      // to HIGHEST — i.e. UNDERPAY them.
      bestViews: groupPayViews(
        rows.map((r) => r.viewCount),
        resolveViewAggregationMode(best.connectedAccount.campaign ?? campaign),
      ),
      // Each row's rate comes from its sync-time snapshot; the post's own
      // campaign (or the cycle campaign) is the fallback for legacy rows.
      rate: resolveRowRate(
        best,
        fallbackRateFromCampaign(best.connectedAccount.campaign ?? campaign),
      ),
      // A BRAND-set override outranks a SELF/legacy one when a matched group
      // carries more than one; deterministic regardless of row order.
      override:
        pickPreferredOverrideRow(
          rows.filter((r) => r.manualEarningsOverride !== null),
        )?.manualEarningsOverride ?? null,
      // Excluded when ANY platform row is excludeFromEarnings OR markedIrrelevant
      // — the whole video is then $0 and its views leave the bonus aggregate.
      excluded: rows.some(
        (r) => r.excludeFromEarnings || r.markedIrrelevantAt !== null,
      ),
      postedAt: best.postedAt,
      dealKey: best.id,
    });
  }

  return computeAggregatePay(videoInputs);
}

/**
 * Group the eligible posts by creator and reduce each to their canonical pay
 * aggregate. Consumed by BOTH the preview (`calculateLivePayCycleOwedEntries`)
 * and the close (`computePayCycleEntryValues`), so the two produce byte-identical
 * per-creator totals BY CONSTRUCTION (identical selector + identical aggregate).
 *
 * Defense in depth (dual-account F1): the brand's OWN id is dropped so neither
 * path can ever pay the org its own owner (an org-root campaign that leaked into
 * a creator post upstream). Dropping it BEFORE the caller computes its active
 * set means the close's stale-row deleteMany purges any historical self-payment
 * entry, and the upsert loop never re-creates it.
 */
function computePayCycleAggregatesByCreator(
  posts: BrandScopedVideoEarningsPostRow[],
  campaign: VideoEarningsCampaign,
  brandId: string,
): Map<string, AggregatePayResult> {
  const postsByCreator = new Map<string, BrandScopedVideoEarningsPostRow[]>();
  for (const post of posts) {
    const creatorId = post.connectedAccount.userId;
    const list = postsByCreator.get(creatorId) ?? [];
    list.push(post);
    postsByCreator.set(creatorId, list);
  }

  if (postsByCreator.has(brandId)) {
    console.error(
      `[pay-cycle] BLOCKED self-payment: creatorId === brandId (${brandId}). ` +
        `The org-root program campaign leaked into a creator post — investigate ` +
        `the upstream campaign-scope guards.`,
    );
    postsByCreator.delete(brandId);
  }

  const aggregates = new Map<string, AggregatePayResult>();
  for (const [creatorId, rows] of postsByCreator) {
    aggregates.set(creatorId, aggregateCreatorPay(rows, campaign));
  }
  return aggregates;
}

/**
 * Map one creator's aggregate to the pay-cycle owed shape (the numbers BOTH the
 * preview and close carry). Every money line is rounded to whole cents (2dp = the
 * Decimal(12,2) PayCycleEntry columns), so the preview's numbers and the close's
 * persisted Decimals are identical to the cent — the Wise-eligible SET digest
 * derived from either agrees BY CONSTRUCTION.
 */
function owedFromAggregate(agg: AggregatePayResult): {
  videoCount: number;
  totalViews: number;
  basePay: number;
  bonusPay: number;
  cpmPay: number;
  totalPay: number;
} {
  return {
    videoCount: agg.videoCount,
    totalViews: agg.totalViews,
    basePay: roundCents(toNum(agg.basePay)),
    bonusPay: roundCents(toNum(agg.bonusPay)),
    cpmPay: roundCents(toNum(agg.cpmPay)),
    totalPay: roundCents(toNum(agg.totalPay)),
  };
}

/**
 * Live owed totals for an OPEN cycle, scoped to the brand's whole program:
 * connectedAccount.campaign.brandId === brandId. Snapshot-less legacy rows fall
 * back to each post's own campaign rate.
 *
 * MONEY SEAM: uses the SHARED `selectPayCycleVideoGroupRows` resolver and the
 * SHARED `computePayCycleAggregatesByCreator` — the exact same set + math the
 * authoritative close runs, so this preview can never promise an owed amount the
 * close won't pay (native posts included).
 *
 * Fix round 2 (MED-3): the money computation is ALWAYS the full brand-scoped map
 * — `creatorIds` is applied ONLY to the RESULT as a display filter (the roster
 * surface renders a subset of creators). The selector + aggregate never see it,
 * so preview and close consume literally identical inputs; scoping the preview
 * can no longer make it diverge from the unscoped close for roster-inconsistent
 * rows.
 */
export async function calculateLivePayCycleOwedEntries(params: {
  brandId: string;
  periodStart: Date;
  periodEnd: Date;
  campaign: VideoEarningsCampaign;
  creatorIds?: string[];
  /**
   * The cycle this preview is for. Both are needed ONLY by the one-time
   * flat-rate lane, which has to consult `CampaignFlatRateClaim` to know
   * whether a creator is still owed it. Omit BOTH (legacy/test callers) and the
   * flat-rate lane is skipped entirely — the preview then shows exactly what it
   * showed before this lane existed, which is the honest answer when the caller
   * has not told us which campaign/cycle it is previewing. Every real caller
   * passes them.
   */
  campaignId?: string;
  payCycleId?: string;
}): Promise<Map<string, LivePayCycleOwedEntry>> {
  // NOTE (merge, fix round 2 / MED-3): main short-circuited here on an EMPTY
  // `creatorIds`, because on main the SELECTOR itself was roster-scoped. Under
  // this seam the roster is a DISPLAY filter applied to the RESULT, so the money
  // computation must run unconditionally — that is the whole MED-3 invariant
  // (pinned by pay-cycle-native-close-parity "creatorIds is a RESULT display
  // filter, NOT a selector scope"). Re-adding the early return silently makes
  // preview and close consume different inputs again. The observable result for
  // an empty roster is identical either way: an empty Map.
  const posts = await selectPayCycleVideoGroupRows({
    brandId: params.brandId,
    periodStart: params.periodStart,
    periodEnd: params.periodEnd,
    // Already-paid exclusion, scoped so this cycle's OWN claims never hide its
    // own videos from its own preview. Every real caller passes payCycleId (see
    // the doc above); a caller that doesn't gets the fail-closed reading where
    // all claims apply.
    forPayCycleId: params.payCycleId,
  });

  const aggregates = computePayCycleAggregatesByCreator(
    posts,
    params.campaign,
    params.brandId,
  );

  // Roster DISPLAY filter (fix round 2, MED-3): applied to the RESULT only,
  // never the money computation above. `creatorIds` present ⇒ keep just those
  // creators for display; the amounts are byte-identical to the unscoped map.
  const rosterFilter = params.creatorIds ? new Set(params.creatorIds) : null;
  const entries = new Map<string, LivePayCycleOwedEntry>();
  for (const [creatorId, agg] of aggregates) {
    if (rosterFilter && !rosterFilter.has(creatorId)) continue;
    // Retainer + flat rate are ROSTER-WIDE lanes applied after this loop, so a
    // video-derived entry starts both at 0 — mirrors the compute core
    // (computePayCycleEntryValues) exactly, keeping preview == close.
    entries.set(creatorId, {
      creatorId,
      ...owedFromAggregate(agg),
      retainerPay: 0,
      flatRatePay: 0,
    });
  }

  // Retainer (stack 2): every ACTIVE roster member (BrandMembership) earns
  // the campaign's fixed per-cycle amount — INCLUDING creators with zero
  // posted videos, who get a fresh zero-video entry here. Mirrors the
  // authoritative compute core (computePayCycleEntryValues) so this live
  // preview shows the same number the close will pay. No proration (owner
  // ruling): full amount regardless of when the creator joined.
  const retainer = activeRetainerAmount(params.campaign);
  if (retainer !== null) {
    const memberships = await prisma.brandMembership.findMany({
      where: {
        brandId: params.brandId,
        ...(params.creatorIds ? { creatorId: { in: params.creatorIds } } : {}),
      },
      select: { creatorId: true },
    });
    const retainerNum = toNum(retainer);
    for (const m of memberships) {
      // Self-payment guard parity with the video loop above.
      if (m.creatorId === params.brandId) continue;
      const existing = entries.get(m.creatorId);
      if (existing) {
        existing.retainerPay = retainerNum;
        // Whole-cent add on two already-2dp numbers (no float drift).
        existing.totalPay =
          Math.round((existing.totalPay + retainerNum) * 100) / 100;
      } else {
        entries.set(m.creatorId, {
          creatorId: m.creatorId,
          videoCount: 0,
          totalViews: 0,
          basePay: 0,
          bonusPay: 0,
          cpmPay: 0,
          retainerPay: retainerNum,
          flatRatePay: 0,
          totalPay: retainerNum,
        });
      }
    }
  }

  // One-time flat rate: same roster-wide shape as the retainer above, MINUS
  // every creator who has already been paid it on this campaign. Mirrors the
  // authoritative compute core (computePayCycleEntryValues) so this preview
  // shows the same number the close will pay — including showing NOTHING for a
  // creator whose flat rate was spent by an earlier cycle.
  const flatRate = activeFlatRateAmount(params.campaign);
  if (flatRate !== null && params.campaignId && params.payCycleId) {
    const spent = await flatRateSpentByAnotherCycle(
      prisma,
      params.campaignId,
      params.payCycleId,
    );
    const memberships = await prisma.brandMembership.findMany({
      where: {
        brandId: params.brandId,
        ...(params.creatorIds ? { creatorId: { in: params.creatorIds } } : {}),
      },
      select: { creatorId: true },
    });
    const flatRateNum = toNum(flatRate);
    for (const m of memberships) {
      // Self-payment guard parity with the video loop above.
      if (m.creatorId === params.brandId) continue;
      if (spent.has(m.creatorId)) continue;
      const existing = entries.get(m.creatorId);
      if (existing) {
        existing.flatRatePay = flatRateNum;
        // Whole-cent add on two already-2dp numbers (no float drift).
        existing.totalPay =
          Math.round((existing.totalPay + flatRateNum) * 100) / 100;
      } else {
        entries.set(m.creatorId, {
          creatorId: m.creatorId,
          videoCount: 0,
          totalViews: 0,
          basePay: 0,
          bonusPay: 0,
          cpmPay: 0,
          retainerPay: 0,
          flatRatePay: flatRateNum,
          totalPay: flatRateNum,
        });
      }
    }
  }

  return entries;
}

// CUSTOM = one-off, brand-picked window. It is a per-cycle value only:
// Campaign.payCycleFrequency (the auto-rollover cadence consumed by
// autoCreatePayCycles below) stays preset-only, so custom cycles never
// auto-roll over — the brand creates the next one when this one closes.
export async function createPayCycle(
  params: {
    campaignId: string;
    brandId: string;
    // Stored verbatim on PayCycle.frequency (a label). Accepts the manual-create
    // set plus DAYS_OF_MONTH for the recurring days-of-month cadence.
    frequency: PayCycleCreateFrequency | AutoPayCycleFrequency;
    periodStart: Date;
    periodEnd: Date;
  },
  // Pass a `tx` to create INSIDE a caller's transaction — auto-create mints the
  // row under the campaign boundary lock so it can't race a capture-extend.
  // Default keeps the standalone (manual-create) behavior byte-identical.
  db: Prisma.TransactionClient = prisma,
): Promise<PayCycle> {
  return db.payCycle.create({
    data: {
      campaignId: params.campaignId,
      brandId: params.brandId,
      frequency: params.frequency,
      periodStart: params.periodStart,
      periodEnd: params.periodEnd,
      status: "OPEN",
    },
  });
}

/**
 * The per-creator owed values a pay cycle would materialise, keyed by creatorId.
 * Fix-round I (I-1): produced by the PURE, non-persisting compute core below so a
 * read-only surface (the close-confirm funding preview) can get the exact numbers the
 * close will bind WITHOUT writing a single PayCycleEntry row or rewriting the total.
 */
interface ComputedPayCycleEntry {
  videoCount: number;
  totalViews: number;
  basePay: Prisma.Decimal;
  bonusPay: Prisma.Decimal;
  cpmPay: Prisma.Decimal;
  /** Per-cycle retainer (stack 2) — own line, additive on totalPay. */
  retainerPay: Prisma.Decimal;
  /** One-time flat rate — own line, additive on totalPay, paid at most once. */
  flatRatePay: Prisma.Decimal;
  totalPay: Prisma.Decimal;
}

/**
 * PURE compute core (Fix-round I, I-1): derive a pay cycle's per-creator owed values
 * from the current window on its row, WITHOUT persisting anything. Every statement here
 * is a READ — no PayCycleEntry upsert/delete, no cycle-total rewrite, no advisory lock.
 * `calculatePayCycleEntries` wraps this with the persistence writes (the authoritative
 * close path); `computePreviewPayCycleEntries` returns the in-memory result for the
 * non-persisting funding preview. Extracting the compute means the preview and the close
 * agree by CONSTRUCTION (same code), not by round-tripping through the DB.
 *
 * `db` defaults to the module `prisma`; pass a `Prisma.TransactionClient` (a `tx`) to
 * read INSIDE a caller's transaction. Reads only, so it never mutates through `db`.
 */
async function computePayCycleEntryValues(
  payCycleId: string,
  db: Prisma.TransactionClient = prisma,
  // Fix round 2: the close resolves the video-group rows ONCE (for the cutover
  // guard + the entry math) and threads them here, so the boundary-locked close
  // tx does the windowed read a SINGLE time. Omitted (preview / capture-anchored
  // snapshot) ⇒ this resolves them itself via the SHARED resolver, so every path
  // still consumes byte-identical inputs.
  presolvedRows?: BrandScopedVideoEarningsPostRow[],
): Promise<Map<string, ComputedPayCycleEntry>> {
  const payCycle = await db.payCycle.findUnique({
    where: { id: payCycleId },
    include: {
      campaign: { select: payCycleEarningsCampaignSelect },
    },
  });

  if (!payCycle) throw new Error("Pay cycle not found");

  // MONEY SEAM — pay native posts at close. The close reads the SAME video-group
  // set as the live-owed preview via the shared resolver: every PlatformPost on
  // an attached account whose canonical video is owned by this cycle's window,
  // NATIVE (PFM-feed-synced) posts INCLUDED. It NO LONGER reads ScheduledPost
  // targets — a native-only creator has NO ScheduledPost, so the old
  // targets-only read paid them $0 while the preview/ledger already showed them
  // owed. That was the UNDERPAYMENT bug this seam closes. Identity is canonical
  // (u:/s:/p:) and each video is assigned to exactly ONE cycle, so a post is
  // counted EXACTLY ONCE and a straddling video pays in ONE cycle only (no
  // double-pay, HARD REQ 1 + HIGH-2).
  //
  // `db` is the close's transaction client, so the read runs INSIDE the boundary
  // lock. That lock serialises this close against concurrent CLOSES /
  // capture-extends on the campaign (the boundary movers), NOT against ordinary
  // metric writers, which don't take it; the single-statement `findMany` under
  // READ COMMITTED is what guarantees a torn-read can't happen (HARD REQ 2). The
  // campaign is the per-post current-rate FALLBACK for snapshot-less legacy rows
  // (each post normally carries its own sync-time snapshot, including
  // override-resolved values for creators with a CreatorPaymentOverride).
  const { campaign } = payCycle;
  const posts =
    presolvedRows ??
    (await selectPayCycleVideoGroupRows({
      brandId: payCycle.brandId,
      periodStart: payCycle.periodStart,
      periodEnd: payCycle.periodEnd,
      db,
      // Videos a PRIOR cycle locked in are excluded; this cycle's own claims are
      // not, so a CLOSED cycle still recomputes to the same total (the maturity
      // settlement delta depends on that).
      forPayCycleId: payCycleId,
    }));

  // Group by creator and run the SHARED aggregate helper — the SAME code the
  // live-owed preview runs (computePayCycleAggregatesByCreator → the canonical
  // computeAggregatePay). Cross-platform collapse by unifiedVideoId,
  // excluded/markedIrrelevant → $0 and out of the bonus aggregate, and BRAND-set
  // override precedence are ALL identical to the preview by construction, so the
  // close pays EXACTLY what the preview showed. The self-payment guard (drop the
  // brand's OWN id) lives in the helper and runs BEFORE the caller computes its
  // active set, so calculatePayCycleEntries' stale-row deleteMany purges any
  // historical self-payment entry and the upsert loop never re-creates it.
  const aggregates = computePayCycleAggregatesByCreator(
    posts,
    campaign,
    payCycle.brandId,
  );

  // Every creator with eligible posts gets an entry (even $0), matching the
  // pre-fix upsert behaviour so the persisted set and the preview agree exactly.
  const result = new Map<string, ComputedPayCycleEntry>();
  for (const [creatorId, agg] of aggregates) {
    const owed = owedFromAggregate(agg);
    result.set(creatorId, {
      videoCount: owed.videoCount,
      totalViews: owed.totalViews,
      // buildVideoEarningsBreakdown already rounds every money line to whole
      // cents (2dp = the Decimal(12,2) PayCycleEntry columns). Wrapping the
      // number in Decimal preserves it exactly, and the preview returns the SAME
      // numbers, so preview-cents and close-cents (and the Wise-eligible SET
      // digest derived from either) agree BY CONSTRUCTION — the two paths run
      // the IDENTICAL helper. This subsumes the old L-5 "round here" safeguard:
      // there is no longer a second compute path that could round differently.
      basePay: new Prisma.Decimal(owed.basePay),
      bonusPay: new Prisma.Decimal(owed.bonusPay),
      // Retainer + flat rate applied AFTER this loop (roster-wide, not per-video).
      retainerPay: new Prisma.Decimal(0),
      flatRatePay: new Prisma.Decimal(0),
      // CPM earnings are their own entry line (never folded into basePay /
      // bonusPay); owed.totalPay already composes base/bonus + cpm + overrides.
      cpmPay: new Prisma.Decimal(owed.cpmPay),
      totalPay: new Prisma.Decimal(owed.totalPay),
    });
  }

  // ─── Retainer (stack 2) ────────────────────────────────────────────────────
  // Owner rulings: a fixed per-creator-per-cycle amount for every ACTIVE
  // member of the brand's roster at compute time — the SAME membership source
  // the payments page lists creators from (BrandMembership, brandId-scoped).
  // Zero-post members get a fresh zero-video entry (they still earn it at
  // close); posting members get it ADDED on top of video earnings. No
  // proration: a mid-cycle join earns the full amount. Runs in this shared
  // compute core so the funding preview and the close agree BY CONSTRUCTION,
  // and the minted entries flow through the same PayCycleEntry → Payment rows
  // as everything else (no special dispatch path). Campaigns without an
  // active retainer never even query the roster — byte-identical to today.
  const retainer = activeRetainerAmount(campaign);
  if (retainer !== null) {
    const memberships = await db.brandMembership.findMany({
      where: { brandId: payCycle.brandId },
      select: { creatorId: true },
    });
    for (const m of memberships) {
      // Self-payment guard parity (dual-account F1): never mint an entry for
      // the brand's own id, even if a membership row leaked one.
      if (m.creatorId === payCycle.brandId) continue;
      const existing = result.get(m.creatorId);
      if (existing) {
        existing.retainerPay = retainer;
        existing.totalPay = existing.totalPay
          .plus(retainer)
          .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
      } else {
        result.set(m.creatorId, {
          videoCount: 0,
          totalViews: 0,
          basePay: new Prisma.Decimal(0),
          bonusPay: new Prisma.Decimal(0),
          cpmPay: new Prisma.Decimal(0),
          retainerPay: retainer,
          flatRatePay: new Prisma.Decimal(0),
          totalPay: retainer,
        });
      }
    }
  }

  // ─── One-time flat rate ────────────────────────────────────────────────────
  // Same roster-wide shape as the retainer above (every ACTIVE BrandMembership,
  // zero-post members included, no proration) with ONE decisive difference: a
  // creator who already has a CampaignFlatRateClaim from a DIFFERENT pay cycle
  // is skipped, permanently. That check plus the claim write in `closePayCycle`
  // (same transaction, same campaign boundary lock, backed by the table's
  // UNIQUE(campaignId, creatorId) index) is the entire once-only guarantee.
  //
  // A claim from THIS cycle deliberately still pays — see
  // `flatRateSpentByAnotherCycle` for why recompute idempotency depends on it.
  //
  // Campaigns without an active flat rate never query the claims table or the
  // roster — byte-identical to the pre-flat-rate path.
  const flatRate = activeFlatRateAmount(campaign);
  if (flatRate !== null) {
    const [memberships, spent] = await Promise.all([
      db.brandMembership.findMany({
        where: { brandId: payCycle.brandId },
        select: { creatorId: true },
      }),
      flatRateSpentByAnotherCycle(db, payCycle.campaignId, payCycleId),
    ]);
    for (const m of memberships) {
      // Self-payment guard parity (dual-account F1): never mint an entry for
      // the brand's own id, even if a membership row leaked one.
      if (m.creatorId === payCycle.brandId) continue;
      // Already paid on an earlier cycle — the lane is spent for this creator.
      if (spent.has(m.creatorId)) continue;
      const existing = result.get(m.creatorId);
      if (existing) {
        existing.flatRatePay = flatRate;
        existing.totalPay = existing.totalPay
          .plus(flatRate)
          .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
      } else {
        result.set(m.creatorId, {
          videoCount: 0,
          totalViews: 0,
          basePay: new Prisma.Decimal(0),
          bonusPay: new Prisma.Decimal(0),
          cpmPay: new Prisma.Decimal(0),
          retainerPay: new Prisma.Decimal(0),
          flatRatePay: flatRate,
          totalPay: flatRate,
        });
      }
    }
  }

  return result;
}

/**
 * Recompute a pay cycle's materialized PayCycleEntry rows (and totalAmount) from the
 * current window on its row — the AUTHORITATIVE persisting path (close +
 * capture-anchored snapshot). Byte-identical to the pre-I behaviour: delete stale rows,
 * upsert a row per creator, then rewrite totalAmount from the persisted set. Fix-round I
 * (I-1) only moved the READ+math half into `computePayCycleEntryValues`; the writes below
 * are unchanged. `db` defaults to `prisma`; pass a `tx` to run the whole recompute INSIDE
 * a caller's transaction (the capture-anchored snapshot re-derives a next cycle's entries
 * in the SAME atomic step that moves its periodStart).
 */
export async function calculatePayCycleEntries(
  payCycleId: string,
  db: Prisma.TransactionClient = prisma,
  // Fix round 2: the close threads the video-group rows it already resolved for
  // the cutover guard, so the entry math reuses them instead of re-reading.
  presolvedRows?: BrandScopedVideoEarningsPostRow[],
): Promise<void> {
  const values = await computePayCycleEntryValues(payCycleId, db, presolvedRows);

  // Delete stale PayCycleEntry rows (architecture P0-3 / P1-9): a creator whose
  // posts all left the period since the last calc won't be in the recomputed
  // set; without this their old entry survives and closePayCycle still pays it.
  const activeCreatorIds = Array.from(values.keys());
  await db.payCycleEntry.deleteMany({
    where: {
      payCycleId,
      creatorId: {
        notIn: activeCreatorIds.length > 0 ? activeCreatorIds : ["__none__"],
      },
    },
  });

  for (const [creatorId, v] of values) {
    await db.payCycleEntry.upsert({
      where: { payCycleId_creatorId: { payCycleId, creatorId } },
      update: {
        videoCount: v.videoCount,
        totalViews: v.totalViews,
        basePay: v.basePay,
        bonusPay: v.bonusPay,
        cpmPay: v.cpmPay,
        retainerPay: v.retainerPay,
        flatRatePay: v.flatRatePay,
        totalPay: v.totalPay,
      },
      create: {
        payCycleId,
        creatorId,
        videoCount: v.videoCount,
        totalViews: v.totalViews,
        basePay: v.basePay,
        bonusPay: v.bonusPay,
        cpmPay: v.cpmPay,
        retainerPay: v.retainerPay,
        flatRatePay: v.flatRatePay,
        totalPay: v.totalPay,
      },
    });
  }

  // Recompute totalAmount from the PERSISTED entry set (architecture P1-9),
  // not the in-memory `totalAmount` accumulator. After the stale-row deletion
  // above, the persisted set is the source of truth — the brand-facing
  // payCycle.totalAmount must equal the sum of what closePayCycle will pay.
  const persisted = await db.payCycleEntry.aggregate({
    where: { payCycleId },
    _sum: { totalPay: true },
  });
  await db.payCycle.update({
    where: { id: payCycleId },
    data: { totalAmount: persisted._sum.totalPay ?? 0 },
  });
}

/**
 * ONCE-ONLY, write side. A creator's flat rate was already claimed by a pay
 * cycle OTHER than the one now closing — the compute core should have omitted
 * the lane for them, so reaching this means the read-check and the claim table
 * disagree. Fail CLOSED: throwing rolls the whole close transaction back (no
 * entries, no Payment rows, no double pay) rather than paying a second time.
 */
export class FlatRateAlreadyClaimedError extends Error {
  readonly campaignId: string;
  readonly payCycleId: string;
  readonly creatorIds: string[];
  constructor(campaignId: string, payCycleId: string, creatorIds: string[]) {
    super(
      `One-time flat rate already claimed on campaign ${campaignId} for creator(s) ` +
        `${creatorIds.join(", ")} by a pay cycle other than ${payCycleId}. Refusing to ` +
        `pay it twice — the close has been rolled back.`,
    );
    this.name = "FlatRateAlreadyClaimedError";
    this.campaignId = campaignId;
    this.payCycleId = payCycleId;
    this.creatorIds = creatorIds;
  }
}

/**
 * ONCE-ONLY, write side — burn the campaign's one-time flat rate for every
 * creator whose just-materialised entry carries a positive `flatRatePay`.
 *
 * MUST be called inside `closePayCycle`'s transaction, AFTER
 * `calculatePayCycleEntries` and while the campaign boundary lock is held. That
 * lock serialises this read-check + insert against any concurrent close on the
 * same campaign, so the compute core's claim read and this write cannot
 * interleave. `CampaignFlatRateClaim`'s UNIQUE(campaignId, creatorId) index is
 * the backstop underneath that reasoning: if the lock ever fails to do its job,
 * the insert raises and the transaction aborts — the failure mode is a refused
 * close, never a second payment.
 *
 * Idempotent for the SAME cycle: a claim already recorded against `payCycleId`
 * (a re-close of a HELD cycle, a retried close) is left exactly as-is.
 *
 * Exported for direct unit testing ONLY (lib/__tests__/pay-cycle-flat-rate.test.ts
 * pins the once-only behaviour and the fail-closed throw). `closePayCycle` is
 * the only production caller — do not call this outside a transaction that
 * holds the campaign boundary lock.
 */
export async function claimCampaignFlatRates(
  db: Prisma.TransactionClient,
  payCycleId: string,
  campaignId: string,
  /**
   * The just-materialised entries carrying a POSITIVE flat rate, passed in by
   * the caller rather than re-queried here. The caller already holds them, and
   * re-deriving the decision from a second read is exactly the race this
   * design avoids (see the call site in closePayCycle).
   */
  rows: readonly { creatorId: string; flatRatePay: Prisma.Decimal }[],
): Promise<void> {
  if (rows.length === 0) return;

  const existing = await db.campaignFlatRateClaim.findMany({
    where: { campaignId, creatorId: { in: rows.map((r) => r.creatorId) } },
    select: { creatorId: true, payCycleId: true },
  });

  const foreign = existing.filter((c) => c.payCycleId !== payCycleId);
  if (foreign.length > 0) {
    throw new FlatRateAlreadyClaimedError(
      campaignId,
      payCycleId,
      foreign.map((c) => c.creatorId),
    );
  }

  const alreadyMine = new Set(existing.map((c) => c.creatorId));
  for (const row of rows) {
    if (alreadyMine.has(row.creatorId)) continue;
    await db.campaignFlatRateClaim.create({
      data: {
        campaignId,
        creatorId: row.creatorId,
        payCycleId,
        // Snapshot what this creator was actually paid — the campaign's
        // flatRateAmount is mutable and must not be trusted retroactively.
        amount: row.flatRatePay,
      },
    });
  }
}

/**
 * Fix-round I (I-1) — the PURE, non-persisting funding-preview calculator. Returns the
 * would-be per-creator entries (creatorId + totalPay) computed IN MEMORY from the live
 * window, WITHOUT writing a single PayCycleEntry row, rewriting the cycle total, or taking
 * the boundary lock. The close-confirm funding preview feeds these to the CONNECT / Wise
 * plan calculators so the modal shows the real number the close will bind, while the GET
 * stays a true read: it can never rewrite a cycle a concurrent close already CLOSED, and a
 * non-OWNER session can no longer mutate payout data through it (there is NO mutation). The
 * ONLY code that MATERIALISES entries is `closePayCycle`, under the boundary lock, on an
 * OPEN cycle. Throws "Pay cycle not found" (parity with `calculatePayCycleEntries`) if the
 * cycle was deleted mid-request, which the route maps to 404.
 */
export async function computePreviewPayCycleEntries(
  payCycleId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<Array<{ creatorId: string; totalPay: Prisma.Decimal }>> {
  const values = await computePayCycleEntryValues(payCycleId, db);
  return Array.from(values, ([creatorId, v]) => ({
    creatorId,
    totalPay: v.totalPay,
  }));
}

type ClosedPayCycle = Prisma.PayCycleGetPayload<{
  include: {
    entries: { include: { creator: { select: { name: true; image: true } } } };
  };
}>;

/**
 * Which money lane a closing cycle routes through — derived from the PER-CREATOR
 * partition (owner ruling, 2026-07-23: rail + auto-payout are set ONLY on
 * BrandMembership, no brand-level default) computed ONCE inside the close tx:
 *   - CONNECT       — every payable auto-lane creator resolved to Stripe Connect
 *                     (each one's OWN rail is STRIPE_CONNECT + auto payout ON,
 *                     and the Connect lane is ready: toggle ON + a usable ACTIVE
 *                     funding source), and none resolved to Wise.
 *   - WISE_BATCH    — every payable auto-lane creator resolved to Wise (each
 *                     one's OWN rail is WISE + auto payout ON, and the Wise lane
 *                     is ready: launch gate + toggle ON + a CONNECTED integration,
 *                     status re-checked live), and none resolved to Connect.
 *   - LEGACY_MANUAL — no creator resolved to an active lane: unset rail, auto
 *                     payout off, or the chosen rail's lane isn't ready — no
 *                     sentinel, no prep, no enqueue (the brand pays each creator
 *                     by hand via the manual Pay-Now lane).
 *   - MIXED         — BOTH auto lanes are active on one cycle — some creators pay
 *                     via Connect, others via Wise, each lane gated by ITS OWN
 *                     prerequisites and scoped to ITS OWN frozen creator set
 *                     (Payment.railAtClose).
 */
export type PayoutRoute = "CONNECT" | "WISE_BATCH" | "LEGACY_MANUAL" | "MIXED";

/**
 * The SINGLE source of truth for which money lane a closing cycle takes. Exported
 * (Codex F1) so read-only surfaces — the close-confirm funding preview — resolve
 * the SAME route the actual close will, instead of keying UI copy on the brand's
 * chosen `brandPayoutMethod` alone. A WISE brand whose kill switch is OFF or whose
 * integration soft-disconnected resolves to LEGACY_MANUAL here, so the preview can
 * warn "Wise payouts are currently unavailable" rather than promising auto-pay.
 * Re-checks the kill switch FRESH and the integration status live on every call.
 */
export async function resolvePayoutRoute(brandId: string): Promise<PayoutRoute> {
  // FRESH read of the brand's chosen rail. A missing/default column ⇒ STRIPE_CONNECT
  // (back-compat: every pre-existing brand behaves exactly as before).
  const brand = await prisma.user.findUnique({
    where: { id: brandId },
    select: { brandPayoutMethod: true },
  });
  const method = brand?.brandPayoutMethod ?? "STRIPE_CONNECT";

  if (method === "WISE") {
    // C2 (spec 3.1 / launch-gate.ts): the LAUNCH GATE is consulted here so a brand the Wise
    // allowlist does NOT clear resolves LEGACY_MANUAL — never a batch. This is the documented
    // "resolvePayoutRoute consults the gate so a gated-off brand resolves LEGACY_MANUAL"
    // contract. The allowlist is an OPTIONAL restriction (owner decision 2026-07-22): an
    // EMPTY allowlist clears EVERY brand, a NON-EMPTY one restricts to its members. Reads
    // FRESH (money/config seam). Checked BEFORE the auto-batch switch: a brand a non-empty
    // allowlist excludes must fall to manual regardless of the automatic-lane toggle.
    const gate = await resolveEffectivePayoutGate(brandId, { fresh: true });
    if (!gate.wiseAllowed) return "LEGACY_MANUAL";
    // INDEPENDENT rail — the brand's OWN Wise balance. Must NOT consult
    // stripeConnectEnabled; it is gated solely by the Wise admin kill switch.
    if (!(await getWisePayoutsEnabled({ fresh: true }))) return "LEGACY_MANUAL";
    // Status re-check is MANDATORY: a soft-disconnect (DELETE /api/brand/integrations/wise)
    // retains the encrypted creds but flips status → DISCONNECTED, so a `provider=WISE`
    // row without `status=CONNECTED` must fall back to the manual lane, never batch.
    const integration = await prisma.paymentIntegration.findFirst({
      where: { brandId, provider: "WISE", status: "CONNECTED" },
      select: { id: true },
    });
    return integration ? "WISE_BATCH" : "LEGACY_MANUAL";
  }

  // STRIPE_CONNECT (default) — evaluate EXACTLY the pre-existing predicate, same
  // short-circuit order, so this branch is byte-identical to the old behaviour:
  //   (toggle ON) && (brand has a usable ACTIVE funding source).
  if (!(await getStripeConnectEnabled({ fresh: true }))) return "LEGACY_MANUAL";
  return (await brandHasUsableConnectFundingSource(brandId))
    ? "CONNECT"
    : "LEGACY_MANUAL";
}

/**
 * Codex G14 — the hard-bind close-drift codes. The close-confirm modal echoes the
 * route + total debit it showed the brand; the close path re-resolves and refuses to
 * proceed if reality drifted (an admin toggle flip mid-modal turning a "manual / no
 * debit" close into a real ACH debit, or the debit changing materially). Surfaced as a
 * typed error the close route maps to 409 { code, currentRoute, currentTotalDebitCents }.
 */
export type CloseDriftCode = "ROUTE_DRIFT" | "DEBIT_DRIFT" | "PREVIEW_REQUIRED";

export class PayCycleCloseError extends Error {
  readonly code: CloseDriftCode;
  readonly currentRoute: PayoutRoute;
  readonly currentTotalDebitCents: number | null;
  constructor(
    code: CloseDriftCode,
    currentRoute: PayoutRoute,
    currentTotalDebitCents: number | null,
  ) {
    super(`Pay cycle close blocked: ${code}`);
    this.name = "PayCycleCloseError";
    this.code = code;
    this.currentRoute = currentRoute;
    this.currentTotalDebitCents = currentTotalDebitCents;
  }
}

/**
 * ONE (platformPost, scheduledPost, oldCycle) collision the cutover guard found:
 * an in-window PlatformPost this close would pay whose ScheduledPost had a
 * sibling target `publishedAt` inside an already CLOSED/PAID cycle that paid the
 * creator — i.e. the pre-native-seam close (which qualified the whole scheduled
 * post via ANY sibling's publishedAt) may already have paid this video there.
 */
export interface CutoverCollision {
  platformPostId: string;
  scheduledPostId: string;
  oldCycleId: string;
}

/**
 * Fix round 2 (MED-6 cutover guard). Thrown from the close tx (⇒ rolls back,
 * ZERO side effects) when the fail-closed cutover check finds a video this cycle
 * would pay that a pre-deploy CLOSED cycle may already have paid under the old
 * any-sibling-publishedAt qualification. The owner reconciles the listed
 * collisions by hand before re-closing; there is no per-video durable pay record
 * to resolve it automatically (PayCycleEntry stores per-CREATOR aggregates only).
 */
export class PayCycleCutoverError extends Error {
  readonly code = "CUTOVER_DOUBLE_PAY_RISK" as const;
  readonly collisions: CutoverCollision[];
  constructor(collisions: CutoverCollision[]) {
    super(
      `Pay cycle close blocked: ${collisions.length} video(s) may already have ` +
        `been paid in a prior closed cycle under the pre-native-seam qualification. ` +
        `Reconcile manually before re-closing.`,
    );
    this.name = "PayCycleCutoverError";
    this.collisions = collisions;
  }
}

/** The expected route + debit the close-confirm modal echoes back (Codex G14). */
export interface CloseExpectation {
  expectedRoute?: PayoutRoute;
  expectedTotalDebitCents?: number;
  /**
   * K-3 (F-I2): the canonical digest of the WISE-eligible SET the preview showed
   * (see {@link wiseEligibleSetDigest}). Bound EXACTLY (no tolerance) on the Wise rail so
   * an equal-total creator SWAP or a per-creator amount change between preview and close is
   * refused. Only meaningful for a WISE_BATCH close where money moves.
   */
  expectedWiseSetDigest?: string;
  /**
   * Phase D (spec 3.2 / G11): the canonical digest of the CONNECT immutable PLAN the
   * preview showed — sorted `creatorId:amountCents` over the FUNDABLE creators (same
   * digest style as {@link wiseEligibleSetDigest}). Bound EXACTLY on the CONNECT rail so
   * an equal-TOTAL creator SWAP (which the 1% debit tolerance misses) is refused: the
   * post-commit prep consumes the persisted plan, so a plan that drifted from the confirmed
   * one must never be paid. Required (missing → PREVIEW_REQUIRED) on a money-moving CONNECT
   * close. Never silently downgrade a previewed pay action.
   */
  expectedConnectPlanDigest?: string;
  /**
   * Per-creator rails (MIXED route): the WISE-lane total the modal previewed, in
   * cents. On a single-rail WISE_BATCH close `expectedTotalDebitCents` carries the
   * Wise total (unchanged back-compat); a MIXED close moves money on BOTH lanes,
   * so the Connect ACH debit keeps `expectedTotalDebitCents` and the Wise lane
   * binds through THIS field (exact cents, no tolerance) + `expectedWiseSetDigest`.
   */
  expectedWiseTotalCents?: number;
}

/**
 * Codex G14: DEBIT_DRIFT tolerance for the CONNECT ACH debit — 1% of the debit,
 * floored at 2¢. The 2¢ floor absorbs the sub-cent ACH gross-up rounding (G12) and any
 * tiny recompute jitter; the 1% band still catches a MATERIAL change (a single creator
 * entering/leaving the fundable set moves the debit far more than 1%). A route flip
 * (toggle/integration change) is caught earlier by ROUTE_DRIFT, not this band.
 */
export function connectDebitDriftToleranceCents(debitCents: number): number {
  return Math.max(2, Math.floor(debitCents * 0.01));
}

/**
 * Codex G14 + fix-round H (F1/F2) — hard-bind the close against what the confirm modal
 * previewed. PURE (no DB read): the caller passes the auto-debit amount that WILL fire
 * for `route`, computed from entries recomputed UNDER THE BOUNDARY LOCK inside the close
 * tx, so the debit we assert is exactly the one that fires (never a pre-close read of
 * empty/stale PayCycleEntry). Throws PayCycleCloseError → the close tx rolls back →
 * ZERO side effects (the cycle stays OPEN, no PaymentIntent, no queue job).
 *
 * `currentAutoDebitCents` semantics per route:
 *   - CONNECT      → the recomputed ACH debit, or `null` when NO creator is fundable
 *                    (no debit fires — a bare close is safe).
 *   - WISE_BATCH   → the Wise-eligible total (money paid from the brand's own Wise
 *                    balance; there is no ACH debit to amount-compare, only "does money
 *                    move"). `0`/`null` ⇒ nobody is Wise-payable → a bare close is safe.
 *   - LEGACY_MANUAL→ always `null` (no auto-debit at all).
 *
 * F1: a null/absent modal echo on an auto-debit route WHERE MONEY WILL MOVE returns
 * 409 PREVIEW_REQUIRED — it never silently passes. The `null`/`0` (no-money) case is
 * the ONLY thing that closes without an echo, and only when nothing actually debits.
 */
export function assertCloseMatchesPreview(
  route: PayoutRoute,
  expectation: CloseExpectation | undefined,
  currentAutoDebitCents: number | null,
  // K-3 (F-I2): the WISE-eligible SET digest recomputed under the boundary lock at close.
  // Only consulted on the WISE_BATCH money-moving path; ignored for CONNECT/LEGACY_MANUAL.
  currentWiseSetDigest?: string | null,
  // Phase D (G11): the CONNECT immutable-PLAN digest recomputed under the boundary lock at
  // close. Only consulted on the CONNECT money-moving path; ignored for WISE/LEGACY_MANUAL.
  currentConnectPlanDigest?: string | null,
  // Per-creator rails: the WISE-lane eligible total recomputed under the boundary lock,
  // in cents. Only consulted on the MIXED route (where `currentAutoDebitCents` carries
  // the CONNECT ACH debit and the Wise lane binds separately through this value).
  currentWiseTotalCents?: number | null,
): void {
  const expectedRoute = expectation?.expectedRoute;
  const expectedDebit = expectation?.expectedTotalDebitCents;
  const moneyMoves =
    currentAutoDebitCents !== null && currentAutoDebitCents > 0;

  if (route === "MIXED") {
    // Per-creator rails: BOTH lanes may move money in one close, so BOTH lanes
    // hard-bind independently — the Connect ACH debit exactly as the CONNECT
    // branch (tolerance band + EXACT plan digest), the Wise total exactly as the
    // WISE_BATCH branch (EXACT cents + EXACT set digest, no tolerance). A lane
    // that moves no money needs no echo for that lane; a route mismatch is always
    // ROUTE_DRIFT; any missing echo on a moving lane is PREVIEW_REQUIRED. Throwing
    // rolls the whole close back — one lane can never close while the other's
    // bind failed.
    const connectMoves = moneyMoves;
    const wiseMoves = currentWiseTotalCents != null && currentWiseTotalCents > 0;
    const combined =
      (currentAutoDebitCents ?? 0) + (currentWiseTotalCents ?? 0);
    const anyMoves = connectMoves || wiseMoves;
    if (anyMoves && !expectedRoute) {
      throw new PayCycleCloseError("PREVIEW_REQUIRED", route, combined);
    }
    if (expectedRoute && expectedRoute !== route) {
      throw new PayCycleCloseError("ROUTE_DRIFT", route, combined);
    }
    if (connectMoves) {
      const currentDebit = currentAutoDebitCents as number;
      if (
        expectedDebit == null ||
        expectation?.expectedConnectPlanDigest == null
      ) {
        throw new PayCycleCloseError("PREVIEW_REQUIRED", route, combined);
      }
      if (currentConnectPlanDigest !== expectation.expectedConnectPlanDigest) {
        throw new PayCycleCloseError("DEBIT_DRIFT", route, combined);
      }
      if (
        Math.abs(currentDebit - expectedDebit) >
        connectDebitDriftToleranceCents(currentDebit)
      ) {
        throw new PayCycleCloseError("DEBIT_DRIFT", route, combined);
      }
    }
    if (wiseMoves) {
      const currentWise = currentWiseTotalCents as number;
      if (
        expectation?.expectedWiseTotalCents == null ||
        expectation?.expectedWiseSetDigest == null
      ) {
        throw new PayCycleCloseError("PREVIEW_REQUIRED", route, combined);
      }
      // EXACT cents + EXACT set — no tolerance on the Wise lane (amount is known
      // exactly; an equal-total creator swap changes the digest).
      if (currentWise !== expectation.expectedWiseTotalCents) {
        throw new PayCycleCloseError("DEBIT_DRIFT", route, combined);
      }
      if (currentWiseSetDigest !== expectation.expectedWiseSetDigest) {
        throw new PayCycleCloseError("DEBIT_DRIFT", route, combined);
      }
    }
    return;
  }

  if (route === "LEGACY_MANUAL") {
    // No auto-debit — a bare close is safe. Only refuse an explicit route mismatch
    // (the modal promised an auto-pay rail; re-confirm against the manual reality).
    if (expectedRoute && expectedRoute !== route) {
      throw new PayCycleCloseError("ROUTE_DRIFT", route, null);
    }
    return;
  }

  if (route === "WISE_BATCH") {
    // Paid from the brand's own Wise balance. K-3 (F-I2): bind the route, the EXACT Wise
    // cents, AND the eligible-SET digest — with NO tolerance on the Wise rail. The Wise
    // amount is known exactly (no ACH fee/FX variance), so the CONNECT 1% DEBIT_DRIFT band
    // MUST NOT apply here: it let an equal-total creator SWAP AND a +1% inflation pass. The
    // digest (sorted creatorId:amountCents) binds set membership AND per-creator cents, so a
    // swap changes it even at an equal total. `currentAutoDebitCents` is the close-time
    // Wise-eligible total (from entries recomputed under the boundary lock). A route mismatch
    // is always ROUTE_DRIFT; the no-money (0) case still closes without an echo.
    if (moneyMoves && !expectedRoute) {
      throw new PayCycleCloseError(
        "PREVIEW_REQUIRED",
        route,
        currentAutoDebitCents,
      );
    }
    if (expectedRoute && expectedRoute !== route) {
      throw new PayCycleCloseError("ROUTE_DRIFT", route, currentAutoDebitCents);
    }
    if (moneyMoves) {
      const currentDebit = currentAutoDebitCents as number;
      // A null/absent echo — amount OR set digest — on a money-moving Wise close never passes.
      if (expectedDebit == null || expectation?.expectedWiseSetDigest == null) {
        throw new PayCycleCloseError("PREVIEW_REQUIRED", route, currentDebit);
      }
      // EXACT cents — no tolerance (a +1¢ Wise inflation is a mismatch, not "within band").
      if (currentDebit !== expectedDebit) {
        throw new PayCycleCloseError("DEBIT_DRIFT", route, currentDebit);
      }
      // EXACT set — an equal-total creator SWAP changes the digest even though cents match.
      if (currentWiseSetDigest !== expectation.expectedWiseSetDigest) {
        throw new PayCycleCloseError("DEBIT_DRIFT", route, currentDebit);
      }
    }
    return;
  }

  // CONNECT — the debit-bearing route. currentAutoDebitCents was computed from the
  // UNDER-LOCK recompute, so this binds the debit that actually fires.
  if (!moneyMoves) {
    // No fundable creators ⇒ this close makes NO ACH debit; nothing to hard-bind. Still
    // refuse an explicit route mismatch.
    if (expectedRoute && expectedRoute !== route) {
      throw new PayCycleCloseError("ROUTE_DRIFT", route, currentAutoDebitCents);
    }
    return;
  }
  const currentDebit = currentAutoDebitCents as number;

  // An explicit route mismatch is the ROOT CAUSE (e.g. the payout toggle flipped ON
  // between preview and close) — surface it as ROUTE_DRIFT even when the stale echo
  // carried no debit (its origin route, e.g. LEGACY_MANUAL, had none), rather than the
  // vaguer PREVIEW_REQUIRED which hides the rail flip from the operator.
  if (expectedRoute && expectedRoute !== route) {
    throw new PayCycleCloseError("ROUTE_DRIFT", route, currentDebit);
  }
  // Phase D (G11): a money-moving CONNECT close now binds the immutable PLAN digest too —
  // a null/absent echo (route, debit, OR plan digest) never passes. Same fail-closed
  // pattern as the Wise rail: never silently downgrade a previewed pay action.
  if (
    !expectedRoute ||
    expectedDebit == null ||
    expectation?.expectedConnectPlanDigest == null
  ) {
    throw new PayCycleCloseError("PREVIEW_REQUIRED", route, currentDebit);
  }
  // EXACT plan set — an equal-TOTAL creator SWAP changes the digest even though the debit
  // stays within the 1% band, so this catches the swap the total tolerance would miss.
  if (currentConnectPlanDigest !== expectation.expectedConnectPlanDigest) {
    throw new PayCycleCloseError("DEBIT_DRIFT", route, currentDebit);
  }
  if (
    Math.abs(currentDebit - expectedDebit) >
    connectDebitDriftToleranceCents(currentDebit)
  ) {
    throw new PayCycleCloseError("DEBIT_DRIFT", route, currentDebit);
  }
}

// Fix-round I (I-1): `materializePayCycleEntriesForPreview` was REMOVED. The round-H F1
// fix made the funding-preview GET materialise PayCycleEntry rows + rewrite the cycle
// total under the boundary lock — a WRITE on a read-only route that (1) could clobber a
// cycle a concurrent close had just CLOSED (status was checked before the lock, never
// re-read under it) and (2) let a non-OWNER / community / impersonated GET mutate payout
// data. The preview is now a PURE calculator (computePreviewPayCycleEntries): it computes
// the would-be entries IN MEMORY and never writes. The ONLY code that materialises entries
// is closePayCycle, under the boundary lock, on an OPEN cycle (below).

/**
 * Fix round 2 (MED-6) — the CUTOVER pre-close guard. Fails the close CLOSED if a
 * video it is about to pay may already have been paid in a prior CLOSED/PAID
 * cycle under the OLD close semantics (which qualified a whole multi-platform
 * ScheduledPost via ANY sibling target's `publishedAt`). The new close keys on
 * `PlatformPost.postedAt`, so such a post can re-enter a later cycle — a
 * one-time double-pay across the deploy boundary.
 *
 * Runs over the RESOLVED video-group rows (`resolvedRows`) — the exact set this
 * close will pay — NOT the raw in-window rows. That matters: a normal straddling
 * multi-platform post is assigned by `selectPayCycleVideoGroupRows` to the cycle
 * of its earliest member and DROPPED from every other cycle, so it never reaches
 * this guard in the later cycle. Only a video genuinely owned by THIS cycle
 * whose scheduled parent also published a sibling into a prior paid cycle is
 * flagged — the real MED-6 collision.
 *
 * STILL REQUIRED after the durable-claim ruling (2026-08-13), and this is the
 * reason: `PayCycleVideoClaim` only covers cycles closed AFTER it shipped.
 * Cycles closed BEFORE it have NO claims and CANNOT be back-filled — the only
 * record they left is `PayCycleEntry`, which stores per-creator aggregates
 * (videoCount / totalViews / the pay decimals) and never recorded a single
 * video identity, so which videos they paid is unrecoverable. This coarse guard
 * remains the ONLY cover for that historical window; deleting it once claims
 * exist would re-open the cutover double-pay for every pre-claim cycle.
 *
 * The check is intentionally FAIL-CLOSED and coarse: it throws on the first
 * ambiguous collision and lists every one for the owner to reconcile. It is a
 * no-op for pure-native / standalone closes (no scheduled parent ⇒ the old close
 * never paid them) and issues NO extra query for them.
 */
async function assertNoCutoverDoublePayForClose(
  payCycle: { brandId: string },
  resolvedRows: BrandScopedVideoEarningsPostRow[],
  tx: Prisma.TransactionClient,
): Promise<void> {
  // Only scheduled-origin rows can collide with the old any-sibling-publishedAt
  // qualification; native/standalone posts never had a ScheduledPost, so the old
  // close could not have paid them. Map each scheduled parent → its creator + a
  // representative platformPostId (for the collision listing).
  const creatorByScheduledPostId = new Map<string, string>();
  const platformPostByScheduledPostId = new Map<string, string>();
  for (const row of resolvedRows) {
    const schedId = row.scheduledPostTarget?.scheduledPostId;
    if (!schedId) continue;
    if (!creatorByScheduledPostId.has(schedId)) {
      creatorByScheduledPostId.set(schedId, row.connectedAccount.userId);
      platformPostByScheduledPostId.set(schedId, row.id);
    }
  }
  if (creatorByScheduledPostId.size === 0) return;

  const scheduledPostIds = [...creatorByScheduledPostId.keys()];

  // Every sibling target of those scheduled posts that actually PUBLISHED (the
  // old close's qualification key). A target with no publishedAt was never paid.
  const targets = await tx.postTarget.findMany({
    where: {
      scheduledPostId: { in: scheduledPostIds },
      publishedAt: { not: null },
    },
    select: { scheduledPostId: true, publishedAt: true },
  });
  if (targets.length === 0) return;

  // The brand's already CLOSED/PAID cycles — the only ones that could have paid.
  const closedCycles = await tx.payCycle.findMany({
    where: { brandId: payCycle.brandId, status: { in: ["CLOSED", "PAID"] } },
    select: { id: true, periodStart: true, periodEnd: true },
  });
  if (closedCycles.length === 0) return;

  // Candidate (oldCycle, creator) pairs: a sibling target published inside a
  // closed cycle's window. Collect them, then confirm the creator was actually
  // PAID (a positive entry) in that cycle with a single batched read.
  interface Candidate {
    scheduledPostId: string;
    creatorId: string;
    oldCycleId: string;
  }
  const candidates: Candidate[] = [];
  const cyclePairs = new Set<string>();
  for (const target of targets) {
    const publishedAt = target.publishedAt;
    if (!publishedAt) continue;
    const creatorId = creatorByScheduledPostId.get(target.scheduledPostId);
    if (!creatorId) continue;
    for (const cycle of closedCycles) {
      if (publishedAt >= cycle.periodStart && publishedAt < cycle.periodEnd) {
        candidates.push({
          scheduledPostId: target.scheduledPostId,
          creatorId,
          oldCycleId: cycle.id,
        });
        cyclePairs.add(`${cycle.id}:${creatorId}`);
      }
    }
  }
  if (candidates.length === 0) return;

  // A creator "was paid" in a closed cycle iff they have a PayCycleEntry there
  // with totalPay > 0 (a $0 entry means the old close counted no money for them).
  const paidEntries = await tx.payCycleEntry.findMany({
    where: {
      payCycleId: { in: [...new Set(candidates.map((c) => c.oldCycleId))] },
      creatorId: { in: [...new Set(candidates.map((c) => c.creatorId))] },
      totalPay: { gt: 0 },
    },
    select: { payCycleId: true, creatorId: true },
  });
  const paid = new Set(paidEntries.map((e) => `${e.payCycleId}:${e.creatorId}`));

  const collisions: CutoverCollision[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (!paid.has(`${candidate.oldCycleId}:${candidate.creatorId}`)) continue;
    const key = `${candidate.scheduledPostId}:${candidate.oldCycleId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    collisions.push({
      platformPostId:
        platformPostByScheduledPostId.get(candidate.scheduledPostId) ?? "",
      scheduledPostId: candidate.scheduledPostId,
      oldCycleId: candidate.oldCycleId,
    });
  }

  if (collisions.length > 0) throw new PayCycleCutoverError(collisions);
}

export async function closePayCycle(
  payCycleId: string,
  // Fix-round H (F1/F2): the close route threads the confirm-modal echo here. When an
  // `expectation` object is passed (always, from the route), the close HARD-BINDS the
  // debit that fires — computed under the boundary lock post-recompute — to that echo
  // and throws PayCycleCloseError on drift/absence (F1 PREVIEW_REQUIRED). Omitting opts
  // (legacy/test callers) keeps the pre-H behaviour byte-identical: no bind, route
  // resolved internally. `route`, when passed, is reused so the rail is resolved ONCE
  // (F2) for the assert + pre-stamp + prep instead of re-resolving mid-close.
  opts?: { route?: PayoutRoute; expectation?: CloseExpectation },
  // Phase D (spec 3.2 / §5 row 1 / G6): the return carries `dispatchPending` — true when
  // the post-commit outbox dispatch did not (yet) succeed, so the close route can answer
  // the truthful { closed: true, dispatchPending } contract instead of a generic 500.
): Promise<ClosedPayCycle & { dispatchPending: boolean }> {
  // Read once OUTSIDE the tx for the campaign id we lock on and a fast-fail
  // guard. The authoritative status re-check happens under the lock below.
  const payCycle = await prisma.payCycle.findUnique({
    where: { id: payCycleId },
  });

  if (!payCycle) throw new Error("Pay cycle not found");
  // Escrow epic (U3, spec §3.3): HELD is an additive alternate-terminal state
  // a PREVIOUS close attempt on THIS cycle can have left behind (insufficient
  // escrow balance) — retrying close on it is exactly how a brand's top-up
  // "un-holds" the cycle, so HELD is accepted here on equal footing with OPEN.
  // Never reachable for a non-escrow-enabled brand (nothing ever sets HELD).
  if (payCycle.status !== "OPEN" && payCycle.status !== "HELD") {
    throw new Error("Pay cycle is not open");
  }

  // F2: the route the assert binds against MUST be the one the close acts on — resolve
  // it ONCE. The route handler already resolved it (to gate act-as etc.) and threads it
  // here; a legacy caller with no opts resolves it internally exactly as before.
  const enforceBind = opts?.expectation !== undefined;

  // Capture the RAIL FACTS (kill switches, launch gate, prerequisites) ONCE, before
  // the tx — the capture-once invariant is unchanged: reading a toggle twice could
  // straddle an admin flip and either re-open the double-pay window or strand
  // pre-stamped rows. What CHANGED with per-creator rails: the facts alone no longer
  // decide one whole-cycle route. The per-creator PARTITION (each creator's OWN
  // rail + auto-payout setting, no brand-level fallback — unset ⇒ manual, gated
  // by each rail's prerequisites, auto-payout-off creators forced manual FIRST)
  // is computed ONCE inside the tx below — from these frozen facts + the
  // per-creator settings and entries read under the boundary lock — then FROZEN
  // durably (per-payment railAtClose + cycle payoutRoute + one outbox row per
  // active lane), so an edit mid-close can never re-partition an already-closed
  // cycle.
  //
  // A legacy caller forcing `opts.route` skips fact capture entirely and closes
  // single-rail exactly as before (every payable creator on the forced lane).
  const forcedRoute = opts?.route;
  const railFacts =
    forcedRoute === undefined ? await resolveRailFacts(payCycle.brandId) : null;

  // Pay stack 3 (cycle payout maturity window): capture the PLATFORM default
  // once, outside the tx — same "capture-once" posture as railFacts above.
  // This is a mode/duration config value, not a money kill-switch, so the
  // cached (non-`fresh`) read is fine; the per-campaign override is read
  // fresh INSIDE the boundary-locked tx below (grouped with the other
  // close-time reads) since that's the value that actually decides whether
  // a settlement row gets created for THIS close.
  const siteSettings = await getSiteSettings();

  const closed = await prisma.$transaction(
    async (tx) => {
      // Serialize every money-minting step of this close against a concurrent
      // capture-extend / auto-create / settle on the SAME campaign: take the
      // boundary lock FIRST, so calculatePayCycleEntries + the Payment writes
      // below run against a window no peer can move until this commits. Without
      // it, a capture could re-slice the window mid-close and the materialised
      // Payment rows would reflect a stale window (panel HARDENING 3). The lock
      // is released at COMMIT/ROLLBACK.
      await acquirePayCycleBoundaryLock(tx, payCycle.campaignId);

      // Re-read status UNDER the lock: a concurrent close could have flipped it
      // between the fast-fail read above and here — never mint twice.
      const current = await tx.payCycle.findUnique({
        where: { id: payCycleId },
        select: { status: true },
      });
      if (!current) throw new Error("Pay cycle not found");
      // Same OPEN-or-HELD acceptance as the fast-fail read above, re-checked
      // under the lock (a concurrent close could have moved it either way
      // since the fast-fail read).
      if (current.status !== "OPEN" && current.status !== "HELD") {
        throw new Error("Pay cycle is not open");
      }

      // Fix round 2: resolve the video-group rows ONCE under the lock — the exact
      // set this close will pay — and share them between the cutover guard and
      // the entry math, so the windowed read happens a SINGLE time in the tx.
      const resolvedRows = await selectPayCycleVideoGroupRows({
        brandId: payCycle.brandId,
        periodStart: payCycle.periodStart,
        periodEnd: payCycle.periodEnd,
        db: tx,
        forPayCycleId: payCycleId,
      });

      // MED-6 cutover guard: FAIL CLOSED (throw → roll back → zero side effects)
      // if a video this close would pay may already have been paid in a prior
      // CLOSED/PAID cycle under the old any-sibling-publishedAt qualification.
      await assertNoCutoverDoublePayForClose(payCycle, resolvedRows, tx);

      // Recompute the materialised entries IN THIS TX (calculatePayCycleEntries
      // is tx-aware since round 1) so they can't drift from the locked window,
      // reusing the rows resolved above (no second windowed read).
      await calculatePayCycleEntries(payCycleId, tx, resolvedRows);

      // LOCK THE VIDEO IDENTITIES IN (owner ruling 2026-08-13). Same transaction
      // as the entries above and every Payment row below, so the claims and the
      // payout commit together or not at all — the close stays atomic and
      // idempotent. From here on no future cycle of this brand can pay any of
      // these videos again, however they are later unlinked, relinked or
      // deleted, because the claim is a plain string key with no FK to cascade.
      await recordPayCycleVideoClaims(
        tx,
        payCycle.brandId,
        payCycleId,
        resolvedRows,
      );

      // Read the recomputed entries ONCE under the lock — they drive the
      // per-creator rail partition here AND the Payment materialisation below.
      const entries = await tx.payCycleEntry.findMany({
        where: { payCycleId },
        // flatRatePay rides along so the once-only claim below is derived from
        // the SAME rows that were just materialised — see claimCampaignFlatRates.
        select: { creatorId: true, totalPay: true, flatRatePay: true },
      });

      // The payable universe: positive-pay, attached, non-self entries — the same
      // predicate every lane calculator applies. Only these creators are ever
      // partitioned onto a money lane.
      const payableEntries = entries.filter(
        (e): e is (typeof entries)[number] & { creatorId: string } =>
          e.creatorId !== null &&
          e.creatorId !== payCycle.brandId &&
          e.totalPay.gt(0),
      );
      const payableCreatorIds = payableEntries.map((e) => e.creatorId);

      // ONCE-ONLY: burn the campaign's one-time flat rate for every creator the
      // recompute above actually awarded it to. INSIDE the tx and under the
      // boundary lock, so the compute core's claim read and this write cannot
      // interleave with a concurrent close on the same campaign; and BEFORE any
      // Payment row is minted, so a throw here rolls the entries back with it
      // and no money moves.
      //
      // Derived from `entries` — the rows the recompute JUST wrote — and NOT
      // from a second read of Campaign.flatRateEnabled. That distinction is a
      // money-correctness one: a brand PATCH turning the lane off can commit
      // between the compute's campaign read and any later re-read (READ
      // COMMITTED), which would skip the claim for entries that nonetheless
      // carry a flat rate — and the next cycle would pay it AGAIN. Reading the
      // decision off the materialised entries makes that window structurally
      // impossible, and costs zero extra queries.
      //
      // Campaigns with no flat rate produce no positive flatRatePay, so they
      // never touch the claim table at all — byte-identical to the pre-flat-rate
      // close path.
      const flatRateRows = entries
        .filter(
          (e): e is (typeof entries)[number] & { creatorId: string } =>
            e.creatorId !== null && (e.flatRatePay?.gt(0) ?? false),
        )
        .map((e) => ({ creatorId: e.creatorId, flatRatePay: e.flatRatePay }));
      if (flatRateRows.length > 0) {
        await claimCampaignFlatRates(
          tx,
          payCycleId,
          payCycle.campaignId,
          flatRateRows,
        );
      }

      // Escrow epic (U3 round 2, C2 CRITICAL — era mutual exclusion): read the
      // brand's CURRENT flag + this cycle's committed era ONCE, under THIS
      // SAME boundary lock, before deciding anything below. `existingFunding`
      // is ALSO reused by the CONNECT plan's era-pin below (no duplicate
      // query).
      const [brandEscrow, existingFunding, existingReservation, campaignPayoutSettings] =
        await Promise.all([
          tx.user.findUnique({
            where: { id: payCycle.brandId },
            select: { escrowEnabled: true },
          }),
          tx.payCycleFunding.findUnique({
            where: { payCycleId },
            select: { id: true, achFeeCents: true },
          }),
          tx.escrowReservation.findUnique({
            where: { payCycleId },
            select: { id: true, status: true },
          }),
          // Pay stack 3: this cycle's campaign override, read under the SAME
          // boundary lock as every other close-time money decision (a
          // brand/admin edit mid-close can't straddle which mode THIS close
          // resolves to).
          tx.campaign.findUnique({
            where: { id: payCycle.campaignId },
            select: { cyclePayoutMode: true, maturityWindowDays: true },
          }),
        ]);

      // Guard B: a cycle whose escrow era is still LIVE (an OPEN or CONSUMED
      // reservation — i.e. NOT released) must never legacy-close, regardless
      // of the brand's CURRENT escrowEnabled flag. Flipping the flag off
      // mid-cycle must never let a still-escrow-committed cycle fall through
      // to the legacy rails (which pull real money from the BRAND's own
      // Connect/Wise/PayPal accounts on top of what's already reserved from
      // escrow — a double-pay).
      if (
        existingReservation &&
        existingReservation.status !== "RELEASED" &&
        !brandEscrow?.escrowEnabled
      ) {
        throw new EscrowEraMismatchError(payCycleId, existingReservation.status);
      }

      // Guard A: a cycle already committed to the LEGACY charge-at-close era
      // (an existing PayCycleFunding row, ANY status) must keep draining on
      // that path (spec §2.6) — never ALSO reserve from escrow, even if the
      // brand's escrowEnabled flag is now on. Mirrors Guard B: an
      // escrowEnabled flip must never re-close an already-legacy-funded
      // cycle under escrow. A non-escrow-enabled brand (the default) is
      // byte-identical to pre-U3 behaviour either way.
      const escrowActiveForThisCycle =
        Boolean(brandEscrow?.escrowEnabled) && !existingFunding;

      // Per-creator rail partition (each creator's OWN setting only,
      // auto-payout-off/unset creators forced manual BEFORE any rail gating),
      // computed ONCE under the boundary lock from the pre-tx frozen facts +
      // the per-creator settings read HERE (in this tx, so the frozen sets
      // reflect close-time DB state under the lock).
      // A forced single-route caller (legacy/test) keeps the pre-existing
      // whole-cycle behaviour: every payable creator on the forced lane.
      let partition: RailPartition;
      let route: PayoutRoute;
      if (forcedRoute !== undefined) {
        route = forcedRoute;
        partition = {
          connect: forcedRoute === "CONNECT" ? payableCreatorIds : [],
          wise: forcedRoute === "WISE_BATCH" ? payableCreatorIds : [],
          manual: forcedRoute === "LEGACY_MANUAL" ? payableCreatorIds : [],
          autoOff: [],
          unset: [],
        };
      } else {
        const prefs = await loadRailOverrides(
          payCycle.brandId,
          payableCreatorIds,
          tx,
        );
        partition = partitionCreatorsByRail(payableCreatorIds, prefs, railFacts!);
        route = deriveCycleRoute(partition, railFacts!);
      }
      const connectLaneSet = new Set(partition.connect);
      const wiseLaneSet = new Set(partition.wise);
      // A lane is ACTIVE when the cycle's route runs it: its single-rail route, or
      // MIXED (both lanes by construction non-empty).
      const connectLaneActive = route === "CONNECT" || route === "MIXED";
      const wiseLaneActive = route === "WISE_BATCH" || route === "MIXED";

      // Fix-round I (I-2): for every close with an ACTIVE Wise lane, resolve the
      // close-time Wise-eligible SET + total ONCE under this lock, from the entries
      // just recomputed — SCOPED to the Wise-lane creators (for a no-override WISE
      // brand that scope IS every payable creator, byte-identical to the single-rail
      // behaviour). The eligible creator IDs FREEZE which rows the batch may pay
      // (stamped below); the total is amount-bound in assertCloseMatchesPreview.
      // Computed independent of enforceBind because the freeze must happen even for
      // a legacy/test caller with no expectation.
      let wiseSplit: WiseEligibilitySplit | null = null;
      if (wiseLaneActive) {
        wiseSplit = await previewWiseEligibilitySplit(
          payCycle.brandId,
          payCycleId,
          tx,
          // Forced-route callers keep the pre-existing unscoped read (the split
          // re-reads the cycle's entries itself); fact-based closes scope to the
          // Wise lane.
          forcedRoute !== undefined
            ? undefined
            : payableEntries.filter((e) => wiseLaneSet.has(e.creatorId)),
        );
      }

      // Phase D (spec 3.2 / G11): for a CONNECT close, resolve the IMMUTABLE PLAN ONCE
      // under this lock, from the entries just recomputed. Computed for EVERY CONNECT
      // close (independent of enforceBind) because the freeze — persisted on the cycle
      // below — must happen even for a legacy/test caller with no expectation, so the
      // post-commit prep (unit d2) can consume the frozen plan verbatim instead of
      // recomputing recipients + amounts from the current READY accounts (which an
      // equal-total creator swap after close would silently change). The plan pairs use
      // each creator's GROSS pay cents (stable — no ACH fee/FX jitter), so the digest
      // catches a SWAP without the sub-cent flakiness the 1% total tolerance absorbs.
      let connectPlanPairs:
        | Array<{ creatorId: string; amountCents: number }>
        | null = null;
      let connectPlanDigest: string | null = null;
      let connectTotalDebitCents: number | null = null;
      // Escrow epic (U3 round 2, H3): the CONNECT-lane fee breakdown
      // (payoutFeesCents/crossBorderFeesCents/fxEstimateCents), captured here
      // so the escrow gate below can size the reservation to gross + these
      // estimated rail fees instead of gross-only. achFeeCents is NOT part of
      // this — that's the LEGACY ACH-deposit-fee-grossed-up-into-the-brand's-
      // debit, irrelevant to escrow (the brand already funded escrow via a
      // deposit; no fresh ACH debit fires for an escrow-active close, see
      // `escrowActiveForThisCycle` below).
      let connectFeeBreakdown: FundingBreakdown | null = null;
      if (connectLaneActive) {
        // Era-pin the plan exactly as prep/preview do (a re-close of an OLD-era funding
        // must not phantom NEW-era fee lines). Reuses the `existingFunding` read
        // from the C2 era-mutual-exclusion block above (no duplicate query).
        const applyFees = existingFunding
          ? existingFunding.achFeeCents !== null
          : true;
        // Per-creator rails: the plan is SCOPED to the Connect-lane creators'
        // entries (for a no-override STRIPE_CONNECT brand that scope IS every
        // payable creator — byte-identical to the single-rail behaviour). A
        // Wise-lane or manual/auto-off creator can therefore never enter the
        // Connect funding plan. Forced-route callers keep the unscoped read.
        const plan = await computeFundingPlan(
          tx,
          payCycleId,
          applyFees,
          forcedRoute !== undefined
            ? undefined
            : payableEntries.filter((e) => connectLaneSet.has(e.creatorId)),
        );
        // The frozen plan = the FUNDABLE creators (ineligibleReason === null), keyed by
        // per-creator GROSS pay cents.
        connectPlanPairs = plan.entries
          .filter((e) => e.ineligibleReason === null)
          .map((e) => ({ creatorId: e.creatorId, amountCents: e.grossAmountCents }));
        connectPlanDigest = wiseEligibleSetDigest(connectPlanPairs);
        // A CONNECT close only debits when ≥1 creator is fundable; otherwise no ACH debit
        // fires (null ⇒ "no money moves" for the assert).
        connectTotalDebitCents =
          plan.fundableCount > 0 ? plan.totalFundingAmountCents : null;
        connectFeeBreakdown = plan.breakdown;
      }

      // Escrow epic (U3 round 2, H3 + H13): the reservation gate, moved HERE
      // (after the rail partition + CONNECT plan are known) so it can (H3)
      // size the reservation to gross + the CONNECT lane's estimated rail
      // fees — DESIGN DECISION: PAYOUT_FEE debits consume the SAME
      // `reservedCents` bucket a PAYOUT debit does (lib/escrow/ledger.ts's
      // bucket-ownership rule), so a gross-only reservation would wedge the
      // LAST leg's fee debit once the disbursement router (U4) starts
      // consuming it leg-by-leg. Wise/manual-lane creators have no codified
      // rail-fee estimator yet (unlike Connect's payoutFeeCents/
      // crossBorderFeeCents/fxEstimateCents, reused verbatim via
      // computeFundingPlan above) — they're sized at gross only; U7's
      // actuals true-up is the documented backstop for that gap, and a
      // future unit building a Wise/PayPal fee estimator can extend this the
      // same way. (H13) freeze every payable creator's payout DESTINATION
      // into a single digest once the rail partition tells us who's
      // Connect-lane (ConnectedPayoutAccount) vs Wise/PayPal-lane
      // (CreatorPayoutInfo).
      let escrowDestinationDigest: string | null = null;
      if (escrowActiveForThisCycle) {
        const grossOwedCents = computeOwedCents(payableEntries);
        const connectFeeEstimateCents = connectFeeBreakdown
          ? connectFeeBreakdown.payoutFeesCents +
            connectFeeBreakdown.crossBorderFeesCents +
            connectFeeBreakdown.fxEstimateCents
          : 0;
        const owedCents = grossOwedCents + connectFeeEstimateCents;

        const gate = await evaluateEscrowCloseGate(tx, {
          brandId: payCycle.brandId,
          payCycleId,
          owedCents,
        });
        if (gate.outcome === "HELD") {
          // Do NOT materialise Payment rows, do NOT touch rails, do NOT write
          // a dispatch-outbox row — the PayCycleEntry rows recomputed above
          // stay as the brand-visible ESTIMATE (spec §3.3 step 4) and NO
          // money moves. closedAt/payoutRoute are left untouched (null on a
          // first-time HELD; a re-HELD retry has nothing to change either).
          const heldCycle = await tx.payCycle.update({
            where: { id: payCycleId },
            data: { status: "HELD" },
            include: {
              entries: { include: { creator: { select: { name: true, image: true } } } },
            },
          });
          return {
            closedCycle: heldCycle,
            route: null,
            dispatchRoutes: [] as PayoutDispatchRoute[],
            escrowHeld: {
              owedCents: gate.owedCents,
              availableCents: gate.availableCents,
              shortfallCents: gate.shortfallCents,
              reason: gate.reason,
            },
          };
        }
        // outcome === "PROCEED": either owedCents was 0 (nothing to reserve)
        // or createEscrowReservationInTx succeeded (idempotent on payCycleId
        // — a retried close of an already-reserved cycle returns the SAME
        // reservation row rather than double-reserving). The reservation
        // itself is consumed leg-by-leg later by the disbursement router (a
        // later unit), not here.
        // ── THE CONNECT LANE HERE IS *NOT* `connectLaneSet` ──────────────────
        // `connectLaneSet` is `partitionCreatorsByRail`'s lane: membership-only
        // (the creator's `rail` override + auto-payout toggle), which never
        // consults ConnectedPayoutAccount. The escrow DISBURSEMENT router does
        // not route by that; it routes by `partitionByRail` (CreatorPayoutInfo
        // WISE/PAYPAL with a usable email wins, else a READY
        // ConnectedPayoutAccount). Freezing the digest against one definition
        // and verifying it against the other made every recompute mismatch for
        // a Connect-onboarded creator with no rail override, and
        // `disburseEscrowCycle` then skipped the whole cycle with
        // DESTINATION_DRIFT on every tick — deterministic, therefore permanent.
        //
        // Both sides now call the SAME resolver. Read inside THIS tx so the
        // lane and the digest see one DB snapshot under the boundary lock.
        const escrowConnectLaneCreatorIds = await resolveConnectLaneCreatorIds(
          tx,
          { brandId: payCycle.brandId, creatorIds: payableCreatorIds },
        );
        escrowDestinationDigest = await computePayoutDestinationDigest(tx, {
          brandId: payCycle.brandId,
          creatorIds: payableCreatorIds,
          connectLaneCreatorIds: escrowConnectLaneCreatorIds,
        });
      }

      // F1/F2: HARD-BIND the debit that is about to fire to the confirm-modal echo,
      // computed from the entries we JUST recomputed under this lock — never a
      // pre-close read of empty/stale PayCycleEntry. A null/absent echo on an
      // auto-debit route where money will move throws PREVIEW_REQUIRED; a route or
      // debit that drifted from the echo throws ROUTE_DRIFT / DEBIT_DRIFT. Throwing
      // rolls this whole tx back, so a drift leaves the cycle OPEN with ZERO side
      // effects (no Payment rows minted, no sentinel stamp, no prep/enqueue).
      if (enforceBind) {
        let currentAutoDebitCents: number | null = null;
        if (route === "CONNECT" || route === "MIXED") {
          currentAutoDebitCents = connectTotalDebitCents;
        } else if (route === "WISE_BATCH") {
          // I-2: bind the Wise-eligible total resolved above (the amount the batch will
          // actually pay from the frozen set).
          currentAutoDebitCents = wiseSplit!.wiseEligibleTotalCents;
        }
        // Throws PayCycleCloseError on drift → rolls back this tx (zero side effects).
        // K-3: pass the close-time Wise SET digest; Phase D: pass the CONNECT plan digest
        // (both recomputed under the boundary lock) so the assert can require EXACT
        // set equality on whichever rail moves money. A MIXED close binds BOTH lanes:
        // the Connect debit via currentAutoDebitCents + plan digest, the Wise lane via
        // currentWiseTotalCents + set digest.
        assertCloseMatchesPreview(
          route,
          opts?.expectation,
          currentAutoDebitCents,
          wiseLaneActive ? (wiseSplit?.digest ?? null) : null,
          connectLaneActive ? connectPlanDigest : null,
          route === "MIXED" ? (wiseSplit?.wiseEligibleTotalCents ?? null) : null,
        );
      }

      // READ-BASED reconcile (replaces the old create-catch-P2002 loop, whose
      // post-catch follow-up queries would die on Postgres 25P02 once the
      // interactive tx is poisoned by the constraint violation). Load the ONE
      // existing Payment per (payCycleId, creatorId) — the partial unique index
      // Payment_payCycleId_creatorId_key guarantees at most one — up front, then
      // decide per creator with NO reliance on constraint violations for control
      // flow. Under the advisory lock this read is race-free; a genuinely
      // unexpected P2002 (should be unreachable) simply propagates and rolls the
      // whole close back — the correct defensive posture.
      const existingPayments = await tx.payment.findMany({
        where: { payCycleId },
        select: { id: true, creatorId: true, amount: true, status: true },
      });
      const existingByCreator = new Map(
        existingPayments.map((p) => [p.creatorId, p]),
      );

      for (const entry of entries) {
        // entry.totalPay is a Prisma.Decimal — use Decimal comparison, not `<=`.
        if (entry.totalPay.lte(0)) continue;
        // A detached entry (creator deleted → creatorId SET NULL) has no creator
        // to materialise a Payment for — skip it; its money already survives as
        // the frozen cycle total.
        if (!entry.creatorId) continue;

        const existing = existingByCreator.get(entry.creatorId);
        if (existing) {
          // Reconcile a drifted amount ONLY on a still-editable payout
          // (PENDING/APPROVED) — never retro-edit a SENT/CONFIRMED/FAILED row.
          // This mirrors BOTH old branches exactly: the existing-check updated a
          // PENDING/APPROVED row, and the P2002-dup branch updated only when the
          // dup was PENDING/APPROVED. `.equals()` is an exact Decimal value
          // compare; the old `!==` was a reference compare that could spuriously
          // fire/miss (audit P1-8). Update sets ONLY `amount`, as before.
          if (
            (existing.status === "PENDING" || existing.status === "APPROVED") &&
            !existing.amount.equals(entry.totalPay)
          ) {
            await tx.payment.update({
              where: { id: existing.id },
              data: { amount: entry.totalPay },
            });
          }
          continue;
        }

        // No Payment row yet — materialise a PENDING one. Pull the creator's
        // saved method; fall back to PAYPAL so the record still exists — the Pay
        // Now UI flags missing info at payout time. (Resolved only on the create
        // path, since `method` is used only here; the old code resolved it for
        // every entry, but the value was never read on the reconcile path.)
        const info = await tx.creatorPayoutInfo.findUnique({
          where: {
            creatorId_brandId: {
              creatorId: entry.creatorId,
              brandId: payCycle.brandId,
            },
          },
          select: { method: true },
        });
        const method = info?.method ?? "PAYPAL";

        await tx.payment.create({
          data: {
            brandId: payCycle.brandId,
            creatorId: entry.creatorId,
            campaignId: payCycle.campaignId,
            payCycleId,
            amount: entry.totalPay,
            currency: "USD",
            method,
            status: "PENDING",
          },
        });
      }

      // Per-creator rails: stamp the FROZEN close-time rail on every
      // still-editable Payment row (railAtClose — IMMUTABLE, mirrors
      // wiseEligibleAtClose: written once here, never rewritten by any lane
      // change). The Connect prep scopes its funding plan to railAtClose=CONNECT
      // rows on a MIXED cycle, so a post-close override flip can never
      // re-partition an already-closed cycle. Lane stamps first; everything
      // still unstamped (manual-rail, auto-payout-off, gate-fallen creators,
      // stale rows of creators no longer in the entry set) is LEGACY_MANUAL.
      if (partition.connect.length > 0) {
        await tx.payment.updateMany({
          where: {
            payCycleId,
            status: { in: ["PENDING", "APPROVED"] },
            creatorId: { in: partition.connect },
          },
          data: { railAtClose: "CONNECT" },
        });
      }
      if (partition.wise.length > 0) {
        await tx.payment.updateMany({
          where: {
            payCycleId,
            status: { in: ["PENDING", "APPROVED"] },
            creatorId: { in: partition.wise },
          },
          data: { railAtClose: "WISE_BATCH" },
        });
      }
      await tx.payment.updateMany({
        where: {
          payCycleId,
          status: { in: ["PENDING", "APPROVED"] },
          railAtClose: null,
        },
        data: { railAtClose: "LEGACY_MANUAL" },
      });

      // #3 HARDENING (close-window double-pay): when this cycle will be
      // Connect-managed, PESSIMISTICALLY stamp the Connect sentinel provider on
      // EVERY still-legacy Payment row of the cycle INSIDE this close tx, before
      // prep runs post-commit. This slams the double-pay window shut from the
      // very first instant: the legacy PayPal/Wise/PATCH atomic claim requires
      // provider IN (null, PAYPAL/WISE), so a sentinel-stamped row can't be
      // claimed. Prep then UNLOCKS the ineligible creators' rows back to null
      // (legacy-payable) — see lockEligiblePaymentRows. No Stripe API call is
      // made here; this is a pure DB stamp.
      //
      // MIXED: the pessimistic Connect stamp is SCOPED to the Connect-lane
      // creators (the Wise lane's rows carry the WISE sentinel below; manual/
      // auto-off rows stay provider=null so their own lanes can pay them). The
      // double-pay-window invariant is preserved: prep can only ever pay
      // creators inside the Connect lane, and every one of those rows is
      // stamped here before commit.
      if (route === "CONNECT") {
        await tx.payment.updateMany({
          where: {
            payCycleId,
            status: { in: ["PENDING", "APPROVED"] },
            provider: null,
          },
          data: { provider: CONNECT_PAYMENT_PROVIDER },
        });
      } else if (route === "MIXED") {
        if (partition.connect.length > 0) {
          await tx.payment.updateMany({
            where: {
              payCycleId,
              status: { in: ["PENDING", "APPROVED"] },
              provider: null,
              creatorId: { in: partition.connect },
            },
            data: { provider: CONNECT_PAYMENT_PROVIDER },
          });
        }
        // Wise lane of a MIXED cycle: identical freeze semantics to the pure
        // WISE_BATCH branch below — stamp ONLY the close-time-eligible subset
        // (⊆ the Wise-lane creators), with the immutable eligibility flag.
        const mixedEligibleIds = wiseSplit?.eligibleCreatorIds ?? [];
        if (mixedEligibleIds.length > 0) {
          await tx.payment.updateMany({
            where: {
              payCycleId,
              status: { in: ["PENDING", "APPROVED"] },
              provider: null,
              creatorId: { in: mixedEligibleIds },
            },
            data: { provider: WISE_PAYMENT_PROVIDER, wiseEligibleAtClose: true },
          });
        }
      } else if (route === "WISE_BATCH") {
        // Fix-round I (I-2): FREEZE the close-time eligible set. Stamp the WISE sentinel
        // on ONLY the creators Wise-eligible at close (wiseSplit.eligibleCreatorIds) — NOT
        // every PENDING/APPROVED row. A creator who switches TO Wise AFTER close can no
        // longer be pulled into the batch (their row stays provider=null → their own lane
        // pays them), so the batch can never inflate beyond the confirmed amount. This
        // still MARKS the batch's rows (the strand observer + the batch query find them by
        // provider=WISE) and does NOT block the manual Wise "Pay Now" lane; mutual
        // exclusion with a manual Pay-Now stays the status-based atomic claim.
        const eligibleIds = wiseSplit?.eligibleCreatorIds ?? [];
        if (eligibleIds.length > 0) {
          await tx.payment.updateMany({
            where: {
              payCycleId,
              status: { in: ["PENDING", "APPROVED"] },
              provider: null,
              creatorId: { in: eligibleIds },
            },
            // Fix-round P (F-P5): stamp the IMMUTABLE close-time eligibility flag in the
            // SAME statement that stamps provider=WISE, on exactly the frozen eligible set.
            // provider is MUTABLE (a post-close manual Wise attempt stamps it; a
            // FAILED→PENDING recovery PATCH keeps it), so the batch + retry gate on
            // wiseEligibleAtClose — NEVER re-written by any lane change — so a row not
            // eligible at close can never be swept into the automatic batch retry.
            data: { provider: WISE_PAYMENT_PROVIDER, wiseEligibleAtClose: true },
          });
        }
      }

      // Pay stack 3: captured once so the settlement's windowEndsAt (below)
      // FREEZES against the exact same instant persisted as the cycle's
      // closedAt — never a second, slightly-later `new Date()` call.
      const closedAt = new Date();

      const closedCycle = await tx.payCycle.update({
        where: { id: payCycleId },
        // Fix-round I (I-3): persist the resolved route DURABLY on the cycle so no
        // downstream code has to infer it from a Payment's provider (which a FAILED manual
        // Wise payout or a re-PENDING'd row could spoof). The Wise retry endpoint gates on
        // payoutRoute === "WISE_BATCH"; a legacy cycle closed before this field existed is
        // NULL and treated as "not a Wise batch" (fail-closed).
        //
        // Phase D (G11): FREEZE the CONNECT immutable plan on the cycle in the SAME write —
        // connectPlanJson is the frozen `{creatorId, amountCents}` array recomputed under
        // this lock, connectPlanDigest its digest. Post-commit prep (unit d2) consumes this
        // verbatim, so an equal-total creator swap after close can never repay a different
        // plan. NULL for non-CONNECT routes.
        data: {
          status: "CLOSED",
          closedAt,
          payoutRoute: route,
          ...(connectLaneActive
            ? {
                connectPlanJson: (connectPlanPairs ??
                  []) as unknown as Prisma.InputJsonValue,
                connectPlanDigest,
              }
            : {}),
          // H13: persist the frozen per-creator destination digest for an
          // escrow-reserved close only (NULL for every legacy cycle).
          ...(escrowActiveForThisCycle ? { escrowDestinationDigest } : {}),
        },
        include: { entries: { include: { creator: { select: { name: true, image: true } } } } },
      });

      // Pay stack 3 (cycle payout maturity window, owner ruling): open the
      // settlement track INSIDE this same boundary-locked tx, iff the
      // resolved mode is MATURITY_WINDOW — a CYCLE_ONLY close (the platform
      // default; today's behavior) creates NO row here, so every existing
      // suite closing a CYCLE_ONLY cycle stays byte-identical. Unconditional
      // on escrow/rail status (unlike the dispatch-outbox section below) —
      // this only opens the settlement's PENDING record; the escrow
      // reservation + payout only happen later, at READY/settle time
      // (evaluateMaturitySettlementGate / settleCycleMaturity), never here.
      //
      // windowEndsAt FREEZES at this exact close instant (`closedAt` above) —
      // a later admin/brand change to the maturity-window setting only
      // affects FUTURE cycles, never retroactively moves an already-open
      // window (owner ruling: no retroactive clawback of an in-flight
      // window's deadline).
      const resolvedCyclePayoutMode = resolveCyclePayoutMode(
        campaignPayoutSettings?.cyclePayoutMode ?? null,
        siteSettings.cyclePayoutMode,
      );
      if (resolvedCyclePayoutMode === "MATURITY_WINDOW") {
        const resolvedMaturityWindowDays = resolveMaturityWindowDays(
          campaignPayoutSettings?.maturityWindowDays ?? null,
          siteSettings.maturityWindowDays,
        );
        const windowEndsAt = new Date(
          closedAt.getTime() + resolvedMaturityWindowDays * 24 * 60 * 60 * 1000,
        );
        await tx.payCycleMaturitySettlement.create({
          data: { payCycleId, windowEndsAt, status: "PENDING" },
        });
      }

      // Phase D (spec 3.2 / G6): TRANSACTIONAL OUTBOX. Write ONE PayoutDispatch
      // intent row (state PENDING) PER ACTIVE LANE in THIS tx, so a committed close
      // ALWAYS carries a durable dispatch intent the worker sweeper can drain — an
      // enqueue/prep failure post-commit can no longer strand the close behind a
      // generic 500. Single-rail closes write exactly one row (unchanged); a MIXED
      // close writes one CONNECT + one WISE_BATCH row (unique on payCycleId+route),
      // dispatched independently so one lane's failure isolates to its payments.
      // LEGACY_MANUAL gets NO row (nothing auto-dispatches). If a write throws, the
      // whole close rolls back — a close with no way to dispatch never commits.
      //
      // Escrow epic (U3 round 2, C2 CRITICAL): an escrow-reserved close writes
      // NO dispatch row at all, regardless of `route` — the legacy Connect
      // fund job / Wise batch pull REAL money from the brand's OWN bank/Wise
      // balance, on top of the money THIS close already reserved from
      // escrow. That machinery isn't repointed to pay from Ripple-held
      // balances yet (U4, a later unit); firing it here would double-charge
      // the brand. Payment rows are still materialised + rail-stamped below
      // (ready for U4 to pick up once it exists) — they just don't
      // auto-dispatch today.
      const dispatchRoutes: PayoutDispatchRoute[] = escrowActiveForThisCycle
        ? []
        : route === "MIXED"
          ? ["CONNECT", "WISE_BATCH"]
          : route === "CONNECT" || route === "WISE_BATCH"
            ? [route]
            : [];
      for (const dispatchRoute of dispatchRoutes) {
        await tx.payoutDispatch.create({
          data: { payCycleId, route: dispatchRoute, state: "PENDING" },
        });
      }

      return { closedCycle, route, dispatchRoutes };
    },
    // The tx holds the boundary lock across calculatePayCycleEntries (reads
    // every post + upserts a row per creator) and a Payment write per creator;
    // on a large roster that can exceed Prisma's default 5s interactive-tx
    // timeout and abort a legitimate close. Give it 30s of run time and up to 5s
    // to acquire a pooled connection (HARDENING 4).
    { timeout: 30_000, maxWait: 5_000 },
  );

  // Escrow epic (U3, spec §3.3 step 4 / §4.5): the tx committed the cycle as
  // HELD (not CLOSED) — no dispatch outbox row exists (dispatchRoutes is []),
  // so skip the dispatch section below entirely and alert now, OUTSIDE the tx
  // (recordAlert opens its own connection via the top-level `prisma` client,
  // same reason the CONNECT/WISE dispatch-failure alerts below are also
  // fired post-commit). WARN, not ERROR — this is an expected, brand-fixable
  // state, not an operator failure.
  if (closed.escrowHeld) {
    const { owedCents, availableCents, shortfallCents, reason } = closed.escrowHeld;
    await recordAlert({
      severity: "WARN",
      source: ALERT_SOURCES.ESCROW_CYCLE_CLOSE,
      code: ALERT_CODES.ESCROW_CYCLE_HELD,
      message:
        reason === "FROZEN"
          ? `Pay cycle ${payCycleId} HELD — brand ${payCycle.brandId}'s escrow account is FROZEN and cannot fund $${(owedCents / 100).toFixed(2)} owed. Requires owner unfreeze, not a top-up.`
          : `Pay cycle ${payCycleId} HELD — brand ${payCycle.brandId}'s escrow balance ($${(availableCents / 100).toFixed(2)} available) is short by $${(shortfallCents / 100).toFixed(2)} of the $${(owedCents / 100).toFixed(2)} owed this cycle. Fund your balance to release payouts.`,
      entityType: "payCycle",
      entityId: payCycleId,
      context: {
        payCycleId,
        brandId: payCycle.brandId,
        owedCents,
        availableCents,
        shortfallCents,
        reason,
      },
    });
    return { ...closed.closedCycle, dispatchPending: false };
  }

  // Phase D (spec 3.2 / §5 row 1 / G6): TRANSACTIONAL-OUTBOX DISPATCH. The close tx has
  // COMMITTED and (for CONNECT / WISE_BATCH) wrote a durable PayoutDispatch intent row.
  // Best-effort dispatch it now via the idempotent claimer. On ANY dispatch failure the
  // outbox row stays PENDING/attempted with its lastError (the worker sweeper — unit d2 —
  // retries) and we return `dispatchPending: true`, so the close route answers a truthful
  // { closed: true, dispatchPending } 200 — NEVER a generic 500 after a committed close.
  // LEGACY_MANUAL has no outbox row → dispatchPayoutIntent is a no-op → dispatchPending
  // stays false.
  let dispatchPending = false;
  if (closed.dispatchRoutes.length > 0) {
    try {
      await dispatchPayoutIntent(payCycleId);
    } catch (err) {
      dispatchPending = true;
      // Keep the existing enqueue/prep-failure operator alert (the row is durably visible
      // in the outbox either way; the strand observer stays the backstop). recordAlert
      // never throws, and we no longer re-raise — the committed close is answered
      // truthfully, not with a 500. Per-creator rails: the dispatcher attempts EVERY
      // lane's outbox row before throwing (PayoutDispatchError carries which lanes
      // failed), so on a MIXED close one alert is recorded PER FAILED LANE and a lane
      // that dispatched cleanly is never re-alerted.
      const failedRoutes: PayoutDispatchRoute[] =
        err instanceof PayoutDispatchError
          ? err.failures.map((f) => f.route)
          : closed.dispatchRoutes;
      for (const failedRoute of failedRoutes) {
        if (failedRoute === "CONNECT") {
          await recordAlert({
            severity: "ERROR",
            source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
            code: ALERT_CODES.STRIPE_CONNECT_PREP_FAILED,
            message: `Stripe Connect prep dispatch FAILED after pay cycle ${payCycleId} was already CLOSED — its PayoutDispatch outbox row stays PENDING for retry; the cycle's Payment rows are sentinel-locked to Connect until prep succeeds or is reconciled by hand. ${err instanceof Error ? err.message : String(err)}`,
            error: err,
            entityType: "payCycle",
            entityId: payCycleId,
            context: {
              payCycleId,
              brandId: payCycle.brandId,
              error: err instanceof Error ? err.message : String(err),
            },
          });
        } else {
          await recordAlert({
            severity: "ERROR",
            source: ALERT_SOURCES.WISE_BATCH_PAYOUTS,
            code: ALERT_CODES.WISE_BATCH_ENQUEUE_FAILED,
            message: `Wise batch enqueue dispatch FAILED after pay cycle ${payCycleId} was already CLOSED — its PayoutDispatch outbox row stays PENDING for retry; the rows stay PENDING+WISE (still manually payable) until the sweeper re-enqueues or they are paid by hand. ${err instanceof Error ? err.message : String(err)}`,
            error: err,
            entityType: "payCycle",
            entityId: payCycleId,
            context: {
              payCycleId,
              brandId: payCycle.brandId,
              error: err instanceof Error ? err.message : String(err),
            },
          });
        }
      }
    }
  }

  // Rolling settlement (owner ruling): a cycle close ALSO progressively settles
  // every PRIOR still-open maturity window of the SAME campaign. Fires AFTER
  // this close's own tx has committed (and after dispatch) — one independent,
  // boundary-locked tx per origin settlement inside settleMaturityOnClose. A
  // crash between them is safe: whatever didn't settle is simply picked up by
  // the next close or the nightly sweep. Best-effort + guarded so it can never
  // turn a committed close into a 500, and so partial test doubles that don't
  // mock the settlement table are skipped entirely (production always mocks it).
  if (typeof prisma.payCycleMaturitySettlement?.findMany === "function") {
    try {
      await settleMaturityOnClose(payCycle.campaignId, payCycleId);
    } catch (err) {
      console.error(
        `[closePayCycle] rolling maturity settlement after closing ${payCycleId} ` +
          `(campaign ${payCycle.campaignId}) failed — prior windows will settle on the ` +
          `next close or the nightly sweep:`,
        err,
      );
    }
  }

  return { ...closed.closedCycle, dispatchPending };
}

export class PayCycleNotHeldError extends Error {
  constructor(payCycleId: string, actualStatus: string) {
    super(
      `Pay cycle ${payCycleId} is ${actualStatus}, not HELD — only a HELD cycle can be cancelled.`,
    );
    this.name = "PayCycleNotHeldError";
  }
}

/**
 * Escrow epic (U3 round 2, M13/M20/L3) — completes the HELD lifecycle's
 * "give up waiting on funding" branch: a brand who does not intend to top up
 * (or wants the cycle off the books) can CANCEL a HELD cycle instead of
 * retrying `closePayCycle` forever. Releases any OPEN reservation back to
 * `availableCents` (no-op-safe — none normally exists for a HELD cycle in
 * this unit's design, since HELD is reached BEFORE a reservation is ever
 * created; the release call stays correct even if a future unit's retry
 * path ever leaves one behind) and moves the cycle to the terminal
 * `CANCELLED` status. Runs under the SAME boundary lock as close, so it
 * can't race a concurrent close/cancel of the same cycle.
 *
 * Only a HELD cycle is cancellable via this path — an OPEN cycle should keep
 * accruing normally (cancelling a still-accruing cycle is a different,
 * out-of-scope action), and CLOSED/PAID/CANCELLED are terminal.
 */
export async function cancelHeldPayCycle(payCycleId: string): Promise<PayCycle> {
  const payCycle = await prisma.payCycle.findUnique({ where: { id: payCycleId } });
  if (!payCycle) throw new Error("Pay cycle not found");
  if (payCycle.status !== "HELD") {
    throw new PayCycleNotHeldError(payCycleId, payCycle.status);
  }

  return prisma.$transaction(async (tx) => {
    await acquirePayCycleBoundaryLock(tx, payCycle.campaignId);

    const current = await tx.payCycle.findUnique({
      where: { id: payCycleId },
      select: { status: true },
    });
    if (!current) throw new Error("Pay cycle not found");
    if (current.status !== "HELD") {
      throw new PayCycleNotHeldError(payCycleId, current.status);
    }

    await releasePayCycleReservation(tx, payCycleId);

    return tx.payCycle.update({
      where: { id: payCycleId },
      data: { status: "CANCELLED" },
    });
  });
}

// ─── Pay stack 3 (cycle payout maturity window) — settlement track ─────────

export interface MaturitySettlementDeltaEntry {
  creatorId: string;
  /** Floored at 0 — see computeMaturitySettlementDelta's doc comment. */
  deltaCents: number;
}

export interface MaturitySettlementDelta {
  /** Only creators with a POSITIVE delta — a $0-delta creator earns nothing
   * from the top-up and gets no PayCycleMaturityPayment row, so there is
   * nothing useful to list for them here either. Sorted by creatorId so the
   * persisted `entriesJson` snapshot is deterministic regardless of Map/Set
   * iteration order. */
  entries: MaturitySettlementDeltaEntry[];
  totalDeltaCents: number;
  /**
   * Round 3 (B1) — the CUMULATIVE per-creator owed, `{ [creatorId]: cents }`,
   * relative to the CLOSE baseline ONLY: max(0, currentTotal − persistedTotal),
   * with nothing netted out for what has already been paid. Creators owed 0 are
   * omitted (same omission as `entries`).
   *
   * This is deliberately NOT the same quantity as `entries`/`totalDeltaCents`,
   * which are INCREMENTAL (already netted against every non-FAILED top-up paid
   * so far) — a wave that owes nothing new has `entries: []` while this map
   * still reports the full $30 the settlement has settled in total. It is
   * computed from the SAME baselines by the SAME
   * {@link reduceMaturityDeltaEntries} formula (an EMPTY paid map), so it can
   * never fork from the delta's rounding or floor-at-0.
   *
   * Persisted to `PayCycleMaturitySettlement.settledOwedByCreatorJson` at
   * TERMINALITY, where it becomes the frozen ceiling the PATCH re-arm guard
   * compares against.
   */
  owedByCreatorCents: Record<string, number>;
}

/**
 * Round 3 (B1) — the settlement statuses after which NO wave will EVER mint
 * again, so the re-arm ceiling must stop tracking live metrics and freeze:
 *   - SETTLED — `settleCycleMaturity` fast-fails on it (both before the tx and
 *     again under the lock) and returns the existing payments verbatim.
 *   - SKIPPED — `settleCycleMaturity` throws {@link MaturitySettlementNotReadyError}.
 * `sweepMaturitySettlements` reinforces both: it only ever scans
 * `PENDING`/`PARTIAL`, so a terminal row is never re-evaluated either.
 * PENDING/PARTIAL/READY/HELD are all still-mintable wave states.
 */
export const TERMINAL_MATURITY_SETTLEMENT_STATUSES = ["SETTLED", "SKIPPED"] as const;

export function isTerminalMaturitySettlementStatus(status: string): boolean {
  return (TERMINAL_MATURITY_SETTLEMENT_STATUSES as readonly string[]).includes(status);
}

/**
 * Round 3 (B1) — read a persisted `settledOwedByCreatorJson` snapshot back into
 * a per-creator cents lookup. Returns `null` for a MISSING snapshot (JSON null,
 * SQL NULL, or any non-object shape), which callers MUST treat as fail-closed —
 * distinct from a PRESENT-but-empty `{}` snapshot, which legitimately means
 * "every creator on this settlement is owed 0".
 */
function readSettledOwedSnapshot(
  raw: Prisma.JsonValue | null | undefined,
): Map<string, number> | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) return null;
  const out = new Map<string, number>();
  for (const [creatorId, value] of Object.entries(raw)) {
    // Defensive: a hand-edited/corrupt entry contributes 0 rather than NaN —
    // NaN would make every `>` comparison false and silently OPEN the guard.
    const cents = typeof value === "number" && Number.isFinite(value) ? value : 0;
    out.set(creatorId, Math.max(0, Math.trunc(cents)));
  }
  return out;
}

/**
 * PURE per-creator reduction shared by {@link computeMaturitySettlementDelta}
 * (the INCREMENTAL wave delta) and
 * {@link computeMaturitySettlementOwedCentsForCreator} (ONE creator's owed
 * relative to the close baseline). ONE formula, two callers — passing an EMPTY
 * `paidByCreator` makes `paidSoFar` 0 for every creator, so each entry
 * collapses to max(0, current − persisted): that creator's whole owed. Passing
 * the real non-FAILED-payments map nets those out for the incremental delta.
 * Extracted (round 1, M1) so the PATCH re-arm guard's "owed" can NEVER fork
 * from the engine's — same ROUND_HALF_UP cents rounding, same per-creator
 * floor-at-0, same persisted∪current∪paid creator-union fencepost, by
 * construction.
 */
function reduceMaturityDeltaEntries(
  persistedByCreator: Map<string, Prisma.Decimal>,
  current: Map<string, ComputedPayCycleEntry>,
  paidByCreator: Map<string, Prisma.Decimal>,
): Pick<MaturitySettlementDelta, "entries" | "totalDeltaCents"> {
  const allCreatorIds = new Set<string>([
    ...persistedByCreator.keys(),
    ...current.keys(),
    ...paidByCreator.keys(),
  ]);

  const entries: MaturitySettlementDeltaEntry[] = [];
  let totalDeltaCents = 0;
  for (const creatorId of allCreatorIds) {
    const persistedTotal = persistedByCreator.get(creatorId) ?? new Prisma.Decimal(0);
    const paidSoFar = paidByCreator.get(creatorId) ?? new Prisma.Decimal(0);
    const currentTotal = current.get(creatorId)?.totalPay ?? new Prisma.Decimal(0);
    const rawDeltaCents = currentTotal
      .minus(persistedTotal)
      .minus(paidSoFar)
      .mul(100)
      .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
      .toNumber();
    const deltaCents = Math.max(0, rawDeltaCents);
    if (deltaCents > 0) {
      entries.push({ creatorId, deltaCents });
      totalDeltaCents += deltaCents;
    }
  }

  entries.sort((a, b) =>
    a.creatorId < b.creatorId ? -1 : a.creatorId > b.creatorId ? 1 : 0,
  );

  return { entries, totalDeltaCents };
}

/**
 * Shared input load for the delta and the owed-total guard: the PERSISTED
 * close-time `PayCycleEntry.totalPay` per creator, plus the CURRENT recomputed
 * totals (via `computePayCycleEntryValues`, UNMODIFIED). Both callers read the
 * exact same two sources through the same `db`/`tx`, so the guard's baseline can
 * never drift from the wave's.
 */
async function loadMaturitySettlementBaselines(
  payCycleId: string,
  db: Prisma.TransactionClient,
): Promise<{
  persistedByCreator: Map<string, Prisma.Decimal>;
  current: Map<string, ComputedPayCycleEntry>;
}> {
  const [persisted, current] = await Promise.all([
    db.payCycleEntry.findMany({
      where: { payCycleId },
      select: { creatorId: true, totalPay: true },
    }),
    computePayCycleEntryValues(payCycleId, db),
  ]);

  const persistedByCreator = new Map<string, Prisma.Decimal>(
    persisted
      .filter(
        (e): e is { creatorId: string; totalPay: Prisma.Decimal } =>
          e.creatorId !== null,
      )
      .map((e) => [e.creatorId, e.totalPay]),
  );

  return { persistedByCreator, current };
}

/**
 * Pay stack 3 (cycle payout maturity window) — the settlement track's
 * compute core. For an ALREADY-CLOSED pay cycle, re-derives each creator's
 * CURRENT owed total by calling `computePayCycleEntryValues` UNMODIFIED (the
 * exact same pure compute core `calculatePayCycleEntries`/
 * `computePreviewPayCycleEntries` use) against the cycle's fixed
 * `[periodStart, periodEnd)` window, then diffs it against the PERSISTED
 * `PayCycleEntry.totalPay` `closePayCycle` wrote at close time.
 *
 * Per-video ceiling (edge case, owner ruling): `computePayCycleEntryValues`
 * reads `PlatformPost.viewCount` as-is — this function never re-implements a
 * freeze ceiling of its own. The ceiling is already enforced UPSTREAM, once
 * per video, by the view-sync jobs (lib/sync/*-sync.ts: a post older than
 * ITS OWN resolved `viewFreezeDays` is excluded from the next sync, so its
 * `viewCount` simply stops changing in the DB — see the `isFrozen` guards in
 * lib/sync/tiktok-sync.ts et al.). A frozen post's views are therefore
 * IDENTICAL at maturity-recompute time to what they were at close, so it can
 * never revive/contribute a fresh delta — by construction, not by a special
 * case here.
 *
 * `manualEarningsOverride` is read LIVE (whatever the DB holds right now) —
 * a brand who changes a video's override between close and the maturity
 * window closing intentionally flows into the top-up (owner ruling: "the
 * creator can still earn money on that post if it hits bonuses or CPM pay or
 * whatever structure the brand sets" — no carve-out for an override change).
 *
 * FLOORED AT 0 per creator (owner ruling: no clawback) — a creator whose
 * CURRENT total is LOWER than what they were already paid at close (a
 * downward override, a full disconnect excluding them from the current
 * roster entirely, or any other decrease) contributes a ZERO delta, never a
 * negative one; money already paid at close is never recouped through this
 * path. Iterates the UNION of persisted-and-current creator ids (not just
 * current-only) specifically so a creator who drops OUT of the current map
 * entirely (e.g. `disconnectedAt` gets set after close, so
 * `computePayCycleEntryValues`'s own connectedAccount filter excludes them)
 * is still considered — their `current` total is treated as 0, which,
 * combined with the floor, correctly yields 0 rather than silently skipping
 * them (skipping would be indistinguishable from "no data", not "verified
 * zero delta").
 *
 * PURE — no writes. `db` defaults to `prisma`; pass a `tx` to read inside a
 * caller's transaction (`settleCycleMaturity` does, to recompute the
 * authoritative delta under the SAME boundary lock it settles within, never
 * trusting a pre-lock read the way every other close-time money decision in
 * this file already refuses to).
 */
export async function computeMaturitySettlementDelta(
  payCycleId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<MaturitySettlementDelta> {
  const [{ persistedByCreator, current }, settlement] = await Promise.all([
    loadMaturitySettlementBaselines(payCycleId, db),
    db.payCycleMaturitySettlement.findUnique({
      where: { payCycleId },
      select: { id: true },
    }),
  ]);

  // Rolling settlement — the baseline per creator is NOT just the close-time
  // PayCycleEntry.totalPay: it is that PLUS every non-FAILED maturity top-up
  // ALREADY paid to this creator for this settlement in earlier waves. Diffing
  // against the cumulative-already-paid figure is what makes successive waves
  // idempotent and no-double-pay BY CONSTRUCTION — a creator whose current
  // total has not moved since the last wave contributes a fresh 0 delta. A
  // FAILED (reversed) top-up is EXCLUDED from the baseline, so its amount
  // correctly re-enters the payable delta on the next wave. Legacy/no-settlement
  // cycles read []: baseline collapses to the pre-rolling close-time total.
  const priorPayments = settlement
    ? await db.payCycleMaturityPayment.findMany({
        where: { settlementId: settlement.id, status: { not: "FAILED" } },
        select: { creatorId: true, amount: true },
      })
    : [];
  const paidByCreator = new Map<string, Prisma.Decimal>();
  for (const p of priorPayments) {
    if (p.creatorId === null) continue;
    const running = paidByCreator.get(p.creatorId) ?? new Prisma.Decimal(0);
    paidByCreator.set(p.creatorId, running.plus(p.amount));
  }

  const delta = reduceMaturityDeltaEntries(persistedByCreator, current, paidByCreator);

  // Round 3 (B1) — the CUMULATIVE owed alongside the INCREMENTAL delta, from the
  // SAME already-loaded baselines (pure, no extra read, so the two can never
  // drift even under a concurrent view sync) and the SAME formula with an EMPTY
  // paid map. `settleCycleMaturity`/`sweepMaturitySettlements` freeze this into
  // `settledOwedByCreatorJson` when the settlement goes terminal.
  const owedByCreatorCents: Record<string, number> = {};
  for (const entry of reduceMaturityDeltaEntries(
    persistedByCreator,
    current,
    new Map<string, Prisma.Decimal>(),
  ).entries) {
    owedByCreatorCents[entry.creatorId] = entry.deltaCents;
  }

  return { ...delta, owedByCreatorCents };
}

/**
 * Round 2 — ONE creator's owed relative to the settlement's close baseline:
 * max(0, currentTotal − persistedTotal) for `creatorId`, in whole cents,
 * computed from the SAME two reads ({@link loadMaturitySettlementBaselines})
 * and the SAME per-creator formula ({@link reduceMaturityDeltaEntries} with an
 * EMPTY paidByCreator) as {@link computeMaturitySettlementDelta} — so it can
 * never fork from the engine's math. Unlike the incremental wave delta, this
 * does NOT net out prior payments: it is the fixed CEILING the PATCH re-arm
 * route (app/api/brand/maturity-payments/[id]) checks that creator's LIVE
 * (non-FAILED) payment total against, enforcing the single-owner invariant
 *
 *   Σ(amountCents of non-FAILED payments for this settlement AND this creator,
 *     INCLUDING the row being re-armed) ≤ that creator's owed
 *
 * so a FAILED top-up whose amount a later settlement wave has already re-minted
 * as a fresh PENDING row cannot ALSO be re-armed into a second live row for the
 * same owed cents (the latent double-pay M1 flags).
 *
 * PER-CREATOR, not aggregate (round 2): the engine's delta is per creator with
 * a floor at 0, so a settlement's aggregate owed can carry headroom that
 * belongs entirely to creator B while creator A is owed nothing. Comparing in
 * aggregate let A's stale FAILED row consume B's headroom and pay A money A is
 * not owed. Scoping BOTH halves of the comparison to one creator is what makes
 * the guard's ceiling mean the same thing the engine's own floor-at-0 means.
 *
 * Returns 0 for a NULL `creatorId` (the column is nullable — ON DELETE SET NULL
 * preserves the financial record when a creator is deleted). Such a row appears
 * in NO per-creator map the engine builds — `persistedByCreator` drops null-
 * creator entries, `computePayCycleEntryValues` keys on a live `userId`, and
 * the delta skips null-creator payments — so the engine would never mint for
 * it, and 0 is that same answer rather than a special case. PURE — reads only;
 * pass a `tx` to read inside the guard's boundary-locked transaction.
 *
 * ── ROUND 3 (B1): TERMINALITY BOUND ──────────────────────────────────────────
 * The live recompute above reads CURRENT view counts with NO time bound, so its
 * value keeps climbing for as long as the view-sync jobs keep running. That is
 * correct ONLY while the settlement can still mint. It cannot, once terminal:
 * `settleCycleMaturity` fast-fails on SETTLED and throws on SKIPPED, and
 * `sweepMaturitySettlements` only scans PENDING/PARTIAL. After terminality the
 * engine's books are CLOSED at whatever the final wave determined — so a
 * ceiling that kept tracking live metrics would invent headroom the engine will
 * never fill, and a stale FAILED row could be re-armed on top of an already-SENT
 * re-mint covering the SAME accrual (wave1 mints $30 → FAILS; wave2 re-mints $30
 * → SENT; final wave sees delta $0 → SETTLED at $30 owed; views then climb
 * post-window → a live ceiling of $90 would ALLOW re-arming the $30 FAILED row,
 * paying it twice).
 *
 * So on a TERMINAL settlement this returns the FROZEN per-creator ceiling
 * persisted at terminality (`settledOwedByCreatorJson`) instead of recomputing.
 * That snapshot is the CUMULATIVE owed (max(0, current − closeBaseline), NOT
 * netted against payments), which is exactly what this comparison needs: it
 * still ALLOWS the legitimate case where the FINAL wave's OWN mint is the row
 * that failed (nothing else is live for that creator, so projected == frozen
 * owed ≤ owed), while refusing the double-cover above (an already-SENT re-mint
 * pushes projected to 2× the frozen owed).
 *
 * A MISSING snapshot on a terminal settlement (NULL — the settlement went
 * terminal before this column shipped) fails CLOSED rather than falling back to
 * the live recompute: the ceiling is 0, i.e. exactly zero headroom, so any
 * re-arm of a positive amount is refused. No migration backfill is performed or
 * needed. (Round 4, MINOR-2: this used to return that creator's Σ non-FAILED
 * total instead; see the inline note — it was provably the same 409 at the cost
 * of an extra query held under the caller's boundary lock.)
 *
 * Rejected alternative — "Σ of ALL payments ever minted, including FAILED" — is
 * NOT a sound ceiling: in the repro above that sum is $60 (the $30 FAILED plus
 * the $30 SENT re-mint), which is exactly the projected total, so `>` is false
 * and the double-pay is ALLOWED. It over-counts by precisely the failed-then-
 * re-minted amount, i.e. by the amount the guard exists to catch.
 */
export async function computeMaturitySettlementOwedCentsForCreator(
  payCycleId: string,
  creatorId: string | null,
  db: Prisma.TransactionClient = prisma,
): Promise<number> {
  if (!creatorId) return 0;

  // Round 3 (B1): terminality check FIRST — a terminal settlement's ceiling is
  // frozen and must never be recomputed from live metrics.
  const settlement = await db.payCycleMaturitySettlement.findUnique({
    where: { payCycleId },
    select: { id: true, status: true, settledOwedByCreatorJson: true },
  });
  if (settlement && isTerminalMaturitySettlementStatus(settlement.status)) {
    const frozen = readSettledOwedSnapshot(settlement.settledOwedByCreatorJson);
    if (frozen) return frozen.get(creatorId) ?? 0;
    // Fail CLOSED on a legacy terminal settlement with no snapshot: ZERO
    // headroom, so the caller's `projected = Σlive + thisRow` exceeds it for
    // any positive row and the re-arm is refused.
    //
    // ── WHY A CONSTANT 0 AND NOT A QUERY (round 4, MINOR-2) ───────────────────
    // This branch used to `findMany` this creator's non-FAILED rows and return
    // Σlive. That is NOT a meaningful ceiling and never was: the caller's test
    // is `Σlive + thisRow > owed`, so with `owed = Σlive` it reduces to
    // `thisRow > 0` — the query's ENTIRE contribution to the decision is
    // "is the row being re-armed worth more than $0?". Since
    // `settleCycleMaturity` is the ONLY minter of PayCycleMaturityPayment rows
    // and it mints strictly one row per delta entry with `deltaCents > 0`
    // (see `reduceMaturityDeltaEntries`, which never pushes a 0), a $0 row
    // CANNOT EXIST — so `thisRow > 0` is unconditionally true and the query
    // could only ever return the same 409 that a constant 0 returns.
    //
    // Dropping it removes a table scan held under the per-campaign boundary
    // advisory lock (the lock-hold cost flagged as a latency concern in an
    // earlier round) for zero behavioural gain. DO NOT "restore" it: it buys
    // nothing but lock-hold time. The only input it ever changed was the
    // unreachable $0-row case, where a constant 0 is the MORE fail-closed
    // answer anyway (refuse rather than allow), and where nothing moves money
    // in either direction.
    return 0;
  }

  const { persistedByCreator, current } = await loadMaturitySettlementBaselines(
    payCycleId,
    db,
  );
  const { entries } = reduceMaturityDeltaEntries(
    persistedByCreator,
    current,
    new Map<string, Prisma.Decimal>(),
  );
  // `entries` OMITS every creator whose delta floored to 0 — the exact same
  // omission that makes a wave mint nothing for them — so `?? 0` is not a
  // fallback, it IS the engine's answer for a creator who is owed nothing.
  return entries.find((e) => e.creatorId === creatorId)?.deltaCents ?? 0;
}

/**
 * A maturity settlement's cumulative top-up cents across EVERY wave, split by
 * WHERE THE MONEY ACTUALLY IS. Round 6 — this used to be a single
 * `Map<string, number>` counting every non-FAILED row, which the brand payments
 * page rendered under the label "Maturity top-up settled: $X". That conflated
 * three materially different things and told the brand money was paid when it
 * was not: a freshly-minted `PENDING` row is an obligation nobody has dispatched
 * yet, and on this table `PENDING` is the state EVERY row is born in
 * (`settleCycleMaturity` mints them all `PENDING`; dispatch is a separate,
 * brand-initiated action). So a settlement that had minted $80 and paid out
 * nothing at all displayed "$80.00 settled".
 */
export interface MaturitySettlementPaidTotals {
  /** SENT + CONFIRMED **and** the provider transfer was actually FUNDED — the
   * payout left Ripple (escrow-backed) or the brand's own rail (non-escrow).
   * This, and only this, may be labelled "paid". */
  paidOutCents: number;
  /**
   * SENT/CONFIRMED but the provider NEVER confirmed funding — the row's
   * `PayCycleMaturityPaymentTransaction.providerStatus` is an explicit
   * "created, outcome unknown" marker (`FUNDING_INDETERMINATE` /
   * `HALTED_BEFORE_FUND`). The money may or may not have moved.
   *
   * ── WHY THIS BUCKET EXISTS ─────────────────────────────────────────────────
   * These rows used to be counted as `paidOutCents` purely because their
   * `status` is SENT, so the brand was shown a "paid out" figure that included
   * money nobody can prove left. That is the single most dangerous class of
   * error in this file: over-reporting payment is indistinguishable from
   * over-reporting truth, and there is no downstream surface that corrects it.
   * The status column alone cannot answer the question — `lib/payout-status.ts`
   * exists on the sibling `Payment` table for exactly this reason, and this
   * table now reads through the same predicate.
   *
   * NOT netted out of what the creator is owed and NOT re-minted: see the
   * KNOWN GAP note on {@link sumMaturityPaidCentsBySettlement}.
   */
  reconcilingCents: number;
  /** PENDING + APPROVED — minted and owed, but no payout has been dispatched.
   * Real money the brand is committed to; NOT money that has moved. */
  awaitingPayoutCents: number;
  /** FAILED — dispatch failed definitively, so the cents were reversed back into
   * the reservation. The creator is STILL OWED. Zero here is what lets the UI
   * tell "nothing owed" apart from "owed, but we failed to pay it". */
  failedCents: number;
}

/**
 * CUMULATIVE cents a maturity settlement has moved, summed across
 * EVERY wave, keyed by settlementId (round 5, FIX 2; split by disbursement
 * state in round 6 — see {@link MaturitySettlementPaidTotals}).
 *
 * ── WHY THIS EXISTS, AND WHY IT IS DERIVED RATHER THAN STORED ───────────────
 * `PayCycleMaturitySettlement.totalDeltaCents` is the LAST WAVE'S INCREMENTAL
 * delta — the figure that wave was about to pay, already netted against
 * everything paid before it. That is exactly right for READY ("confirm this
 * $20") and HELD ("this $20 could not be funded"), and exactly WRONG as a
 * settled total: a window that paid $50 in wave 1 and $30 in wave 2 terminalises
 * with a $0 remainder, so `totalDeltaCents` is 0 and a "settled" summary reading
 * it announced "$0.00" for a window that moved $80.
 *
 * Derived, not a frozen column, for three reasons:
 *   1. It CANNOT drift the way `settledOwedByCreatorJson` could. That column had
 *      to be frozen because it is a live recompute that keeps climbing with view
 *      counts. This is a sum over minted PayCycleMaturityPayment rows, whose
 *      `amount` is written once at materialisation and never updated — the sum
 *      is already stable without freezing it.
 *   2. It is correct RETROACTIVELY. Settlements that went SETTLED before this
 *      fix have no snapshot to backfill; their payment rows are right there.
 *   3. It needs no migration, and the payment rows are already the audit record
 *      the per-payment UI list renders from — one source of truth, not two.
 *
 * FAILED rows are reported SEPARATELY rather than dropped: a definitive dispatch
 * failure reverses its cents back into the reservation, so that money did not
 * leave — but the creator is still owed it, and a UI that simply omits it ends
 * up announcing "nothing additional owed" over an unpaid debt. Note the engine's
 * baseline (`computeMaturitySettlementDelta`) independently nets out non-FAILED
 * top-ups so a later wave re-mints failed ones; that logic is unchanged and must
 * stay `not: FAILED` — this split is a REPORTING concern only and no money
 * decision reads it.
 *
 * Cents are rounded PER ROW before summing (each `amount` is a Decimal(12,2), so
 * per-row rounding is exact) — never sum the floats and round once.
 *
 * ── KNOWN GAP, DELIBERATELY LEFT OPEN (documented, not hidden) ───────────────
 * This function now tells the TRUTH about an unfunded SENT row (it reports
 * `reconcilingCents`, never `paidOutCents`), but it does not RESOLVE one. Two
 * pieces are still missing, and both are larger than a reporting change:
 *
 *   1. NO RECONCILER. `lib/escrow/wise-reconcile.ts` polls the provider for the
 *      eventual outcome of an AMBIGUOUS send — but only over the `Payment`
 *      table. `PayCycleMaturityPayment` has no equivalent arm, so an
 *      indeterminate maturity top-up has nothing that can ever move it. Adding
 *      one means a maturity-shaped `resolveConfirmed`/`resolveFailed` pair
 *      (including the deferred maturity PAYOUT ledger entry) plus a PayPal arm.
 *
 *   2. THE ENGINE BASELINE STILL COUNTS IT. `computeMaturitySettlementDelta`
 *      builds its rolling baseline from `status: { not: "FAILED" }`, so an
 *      unfunded SENT row is netted out of the creator's payable delta on every
 *      later wave. Excluding it there would re-mint the amount — and that is
 *      NOT a safe unilateral change: the money may genuinely have moved, in
 *      which case a re-mint pays the creator TWICE while the original row is
 *      still live. Under-reporting the delta strands money that a human can
 *      still release; a double-pay cannot be recalled. The baseline therefore
 *      stays as it is until (1) exists to decide the row's real outcome, which
 *      is the only thing that makes the exclusion sound.
 *
 * Until then the honest position is: the row is visible, it is labelled
 * "reconciling", and it is NOT claimed as paid.
 */
export async function sumMaturityPaidCentsBySettlement(
  settlementIds: string[],
  db: Prisma.TransactionClient = prisma,
): Promise<Map<string, MaturitySettlementPaidTotals>> {
  const byId = new Map<string, MaturitySettlementPaidTotals>();
  if (settlementIds.length === 0) return byId;
  const rows = await db.payCycleMaturityPayment.findMany({
    where: { settlementId: { in: settlementIds } },
    select: {
      settlementId: true,
      amount: true,
      status: true,
      // The funding half of the answer. `status` alone says only "we asked the
      // provider"; `providerStatus` is where the two lanes that deliberately
      // leave a row SENT WITHOUT MOVING MONEY record that fact
      // (FUNDING_INDETERMINATE from an AMBIGUOUS Wise/PayPal outcome,
      // HALTED_BEFORE_FUND from the emergency stop). Nothing read this column
      // before, which is what made those markers inert.
      transaction: { select: { providerStatus: true } },
    },
  });
  for (const row of rows) {
    const cents = Math.round(toNum(row.amount as Parameters<typeof toNum>[0]) * 100);
    const totals =
      byId.get(row.settlementId) ??
      { paidOutCents: 0, reconcilingCents: 0, awaitingPayoutCents: 0, failedCents: 0 };
    // PaymentStatus: PENDING | APPROVED | SENT | CONFIRMED | FAILED.
    const providerStatus = row.transaction?.providerStatus ?? null;
    if (isSettled(row.status, providerStatus)) {
      totals.paidOutCents += cents;
    } else if (row.status === "SENT" || row.status === "CONFIRMED") {
      // SENT/CONFIRMED with an unfunded provider marker — money may not have
      // moved. NEVER "paid out".
      totals.reconcilingCents += cents;
    } else if (row.status === "FAILED") {
      totals.failedCents += cents;
    } else {
      totals.awaitingPayoutCents += cents;
    }
    byId.set(row.settlementId, totals);
  }
  return byId;
}

export class MaturitySettlementNotFoundError extends Error {
  constructor(payCycleId: string) {
    super(
      `Pay cycle ${payCycleId} has no PayCycleMaturitySettlement row — either its ` +
        `campaign was not on MATURITY_WINDOW mode when it closed, or it hasn't closed yet.`,
    );
    this.name = "MaturitySettlementNotFoundError";
  }
}

/**
 * The statuses a settlement may be in when a **FINAL** (terminal) maturity wave
 * executes against it — i.e. the states in which the brand has already consented
 * to the money moving.
 *
 * ── WHY THE CONSENT GATE IS WINDOW-SHAPED, NOT STATUS-SHAPED (round 6) ───────
 * `settleMaturityOnClose` filters its candidate set on STATUS
 * (`PENDING`/`PARTIAL`/`HELD`, deliberately excluding `READY`), which reads like
 * a consent gate but is not one: **finality is decided by the WINDOW, not by the
 * status.** `settleCycleMaturity` computes `isFinal` from `windowEndsAt <= now`
 * alone, so a settlement whose window has ENDED but which is still
 * `PENDING`/`PARTIAL` — because the nightly sweep has not visited it yet —
 * passed that status filter and was driven straight to `SETTLED`: payment rows
 * minted and escrow drawn with ZERO brand consent, never passing through
 * `READY` at all. Whether consent was required therefore depended on which of
 * two jobs won a race (reproduced: a 10,000c account went to 9,000c on a
 * settlement the brand never approved).
 *
 * `sweepMaturitySettlements` is the ONLY writer of `READY`, so an
 * ended-but-unswept settlement is exactly the UN-CONSENTED case. The gate below
 * therefore checks finality and consent TOGETHER, inside the same boundary-
 * locked read that decides finality — it is not a query filter, so no caller
 * (close driver, nightly sweep, the brand's own POST, or anything added later)
 * can route around it.
 *
 * ── THE RULE THIS ENCODES, AND THE EVIDENCE FOR IT ──────────────────────────
 * The consent model in this system is window-shaped and **escrow-AGNOSTIC**:
 *
 *   1. While the window is OPEN, incremental top-up waves auto-pay with no brand
 *      click, for escrow and non-escrow brands alike (owner ruling 1: extra
 *      earnings "pay out as later cycles close"). Consent is standing, granted
 *      by the campaign terms.
 *   2. Once the window has ENDED, the TERMINAL wave requires the brand's
 *      explicit confirm. The sweep publishes the authoritative figure as
 *      `READY`; the payments page renders "Confirm top-up" against it; that
 *      click is the consent.
 *
 * It would have been tempting to exempt escrow-backed brands ("the money is
 * already deposited, the per-cycle click is vestigial"). The code says
 * otherwise, in three independent places:
 *
 *   (a) `settleMaturityOnClose`'s `READY` exclusion carries NO escrow predicate.
 *       Were escrow-backed brands meant to auto-confirm, the exclusion would be
 *       conditional on `escrowEnabled`. A `READY` settlement is inert for every
 *       brand.
 *   (b) The rationale recorded on that exclusion names the escrow draw ITSELF as
 *       the harm — a brand disputing the figure "would have had the next
 *       scheduled close mint the payment rows, DRAW THE $400 FROM ESCROW, and
 *       flip the settlement SETTLED anyway". Escrow is the gate's motivating
 *       example, not its exemption.
 *   (c) The regression test pinning that property deliberately seeds
 *       `escrowEnabled: true` so the "no cents drawn" assertion is non-vacuous.
 *       The consent property is pinned ON the escrow path.
 *
 * And the money asymmetry runs OPPOSITE to the intuition. For an ESCROW-backed
 * brand `settleCycleMaturity` itself moves money (`postMaturityPayoutLedger-
 * EntryInTx` debits `availableCents`/`lifetimePaidOutCents` at wave time). For a
 * NON-escrow brand it writes ZERO escrow entries and only mints `PENDING` rows;
 * every actual disbursement needs the brand to POST
 * `/api/brand/maturity-payments/[id]/payout/{wise,paypal}` themselves with their
 * OWN credentials, and no cron dispatches them (the only maturity cron is the
 * sweep, which is documented NO-MINTING / NO-MONEY-MOVEMENT). So "charging a
 * payment method without a click" cannot happen off-escrow — the un-consented
 * money movement is precisely the ESCROW case.
 *
 * `HELD` counts as consented: it is the state an ALREADY-AUTHORIZED wave lands
 * in when the escrow balance was short, and retrying it finishes an authorized
 * instruction rather than starting an unauthorized one. See the caveat recorded
 * on {@link MaturityFinalWaveNotConsentedError}.
 */
export const CONSENTED_FINAL_MATURITY_WAVE_STATUSES = ["READY", "HELD"] as const;

/**
 * A wave that would be FINAL (its window has ended, so it terminalises the
 * settlement) was attempted against a settlement the brand has not consented to
 * — `PENDING` or `PARTIAL`, i.e. the nightly sweep has not yet published it as
 * `READY` for the brand to confirm.
 *
 * Refusing is SELF-HEALING, not a dead end: the only way to be ended-and-
 * `PENDING`/`PARTIAL` is "the sweep has not run yet", and
 * `sweepMaturitySettlements` scans exactly `PENDING`/`PARTIAL` with
 * `windowEndsAt <= now`. It will move the row to `READY` (brand confirms),
 * `SETTLED` (earlier waves already covered it) or `SKIPPED` (nothing was ever
 * owed) on its next run. Nothing is stranded and no money is lost — the top-up
 * simply waits for the consent step it was always supposed to pass through.
 *
 * KNOWN RESIDUE (deliberately NOT changed here, flagged for the owner): a `HELD`
 * settlement whose window has since ended IS still auto-advanced to `SETTLED` by
 * the close driver. When that `HELD` came from a brand's own "Retry top-up"
 * click, or from a wave the brand confirmed, it is genuinely consented. When it
 * came from an OPEN-window auto-wave that could not be funded, the brand never
 * clicked anything — and the amount recomputed at retry time may exceed what was
 * originally held. Distinguishing those two would need provenance the row does
 * not currently carry, and auto-retry-on-close is `HELD`'s documented purpose,
 * so this change leaves it alone rather than silently altering it.
 */
export class MaturityFinalWaveNotConsentedError extends Error {
  constructor(payCycleId: string, actualStatus: string) {
    super(
      `Pay cycle ${payCycleId}'s maturity window has ENDED, so this wave would be ` +
        `FINAL — but the settlement is ${actualStatus}, not one of ` +
        `${CONSENTED_FINAL_MATURITY_WAVE_STATUSES.join("/")}. A final wave mints payment ` +
        `rows and draws escrow, so it may only run against a settlement the brand has ` +
        `consented to. The nightly sweep (sweepMaturitySettlements) is the only writer ` +
        `of READY; it will publish this settlement for the brand to confirm (or ` +
        `terminalise it as SETTLED/SKIPPED if nothing is left) on its next run.`,
    );
    this.name = "MaturityFinalWaveNotConsentedError";
  }
}

export class MaturitySettlementNotReadyError extends Error {
  constructor(payCycleId: string, actualStatus: string) {
    super(
      `Pay cycle ${payCycleId}'s maturity settlement is ${actualStatus} — a terminal ` +
        `state with nothing left to settle. SKIPPED means the sweep found the window ` +
        `closed with nothing ever owed; there is no top-up to confirm. (PENDING/PARTIAL/` +
        `READY/HELD are all settleable wave states and never reach here.)`,
    );
    this.name = "MaturitySettlementNotReadyError";
  }
}

export interface SettleCycleMaturityResult {
  settlement: PayCycleMaturitySettlement;
  /** Empty when HELD (mirrors closePayCycle: a HELD outcome materialises NO
   * payment rows) or when the settled delta was $0 (nothing to pay). */
  payments: PayCycleMaturityPayment[];
  held: null | {
    owedCents: number;
    availableCents: number;
    shortfallCents: number;
    reason: "NO_ACCOUNT" | "FROZEN" | "INSUFFICIENT";
  };
}

/**
 * Pay stack 3 (cycle payout maturity window) — the brand-confirm settle
 * action (the ONLY place this runs: `app/api/brand/pay-cycles/[id]/
 * maturity-settle/route.ts`'s POST handler). Boundary-locked (the SAME lock
 * `closePayCycle`/`cancelHeldPayCycle` take, on the cycle's campaign) so a
 * settle can never race a concurrent close/cancel/settle/capture-extend of
 * the same campaign.
 *
 * Idempotent on the settlement's status: an already-SETTLED row short-
 * circuits (fast-fail read BEFORE the tx, re-checked under the lock) and
 * returns its existing payments verbatim — a retried confirm click (double-
 * submit, a client retry after a dropped response) never double-pays.
 * READY and HELD are both acceptable starting states (mirrors closePayCycle's
 * OPEN-or-HELD dual acceptance) — a HELD settlement (a previous attempt found
 * insufficient escrow) is exactly what a brand's top-up + retry un-holds.
 * SKIPPED (the sweep found nothing was ever owed) throws
 * {@link MaturitySettlementNotReadyError}. PENDING/PARTIAL are valid entry
 * points ONLY while the window is still open: once it has ended, a wave would be
 * FINAL and the consent gate refuses them with
 * {@link MaturityFinalWaveNotConsentedError} — see
 * {@link CONSENTED_FINAL_MATURITY_WAVE_STATUSES}.
 *
 * Recomputes the delta FRESH under this same lock via
 * `computeMaturitySettlementDelta` — the authoritative figure this settle
 * acts on. It does NOT trust the nightly cron's READY-time snapshot (which
 * can go stale between READY and the brand's confirm click): the FINAL
 * `entriesJson`/`totalDeltaCents` persisted here always overwrites whatever
 * the cron wrote, mirroring this file's "never trust a pre-lock read"
 * posture for every other close-time money decision.
 *
 * No clawback (owner ruling): `computeMaturitySettlementDelta` floors every
 * per-creator delta at 0, so `owedCents` here is NEVER negative — the only
 * branches are `0` (nothing crossed a bonus/CPM tier since close; settles
 * immediately with zero payments) and `> 0`.
 *
 * Escrow-enabled brands: runs `evaluateMaturitySettlementGate` (the
 * settlement-track mirror of `evaluateEscrowCloseGate`) to reserve the delta
 * out of the SAME `EscrowAccount` the close-time reservation drew from; a
 * HELD outcome here persists the computed snapshot but performs NO payout —
 * exactly like a HELD close, the brand's top-up + a retried confirm is the
 * un-hold path. On PROCEED, consumes the reservation via a single real
 * `MATURITY_PAYOUT` ledger entry (real money movement inside Ripple's own
 * escrow ledger).
 *
 * Non-escrow brands (or a $0 delta): skip the escrow gate/reservation
 * entirely — mirrors `closePayCycle`'s own `escrowActiveForThisCycle` branch,
 * where a non-escrow close never reserves anything either.
 *
 * ACCEPTED SIMPLIFICATION (flagged in the PR, not a silent stub): every
 * `PayCycleMaturityPayment` row this function creates is `status: "PENDING"`
 * regardless of rail — mirroring the existing LEGACY_MANUAL Payment-row
 * pattern already shipped in this codebase. Live Stripe Connect/Wise/PayPal
 * provider dispatch (mirroring `disburseEscrowCycle`'s ~800-line rail
 * router) is deliberately deferred to a follow-up unit; none of this unit's
 * required tests need a successful live-provider payout, and attempting a
 * full mirror under time pressure carries real money-movement-bug risk. A
 * known gap this leaves: the existing "Pay Now" UI operates only on the
 * `Payment` model, so it cannot act on these PENDING rows yet — see the PR
 * description.
 */
export async function settleCycleMaturity(
  payCycleId: string,
): Promise<SettleCycleMaturityResult> {
  const payCycle = await prisma.payCycle.findUnique({ where: { id: payCycleId } });
  if (!payCycle) throw new Error("Pay cycle not found");

  const settlement = await prisma.payCycleMaturitySettlement.findUnique({
    where: { payCycleId },
  });
  if (!settlement) throw new MaturitySettlementNotFoundError(payCycleId);

  // Fast-fail read BEFORE the tx — a repeat click on an already-SETTLED
  // settlement is a normal, harmless UI race, not worth taking the lock for.
  if (settlement.status === "SETTLED") {
    const payments = await prisma.payCycleMaturityPayment.findMany({
      where: { settlementId: settlement.id },
    });
    return { settlement, payments, held: null };
  }
  // SKIPPED is the only reject decidable WITHOUT the window: the sweep already
  // found the window closed with nothing ever owed. PENDING/PARTIAL/READY/HELD
  // are all potentially-valid wave entry points from here, but PENDING/PARTIAL
  // are additionally subject to the window-shaped consent gate inside the
  // transaction below — which is where they are refused once the window has
  // ended, since that is the read that decides finality. (The close-triggered
  // and sweep paths never pass a SKIPPED row here; only a stray manual confirm
  // can, and it gets a 400.)
  if (settlement.status === "SKIPPED") {
    throw new MaturitySettlementNotReadyError(payCycleId, settlement.status);
  }

  const result = await prisma.$transaction(
    async (tx) => {
      await acquirePayCycleBoundaryLock(tx, payCycle.campaignId);

      // Re-read UNDER the lock: a concurrent settle/close-wave could have
      // flipped status between the fast-fail read above and here.
      const current = await tx.payCycleMaturitySettlement.findUnique({
        where: { payCycleId },
      });
      if (!current) throw new MaturitySettlementNotFoundError(payCycleId);
      if (current.status === "SETTLED") {
        const payments = await tx.payCycleMaturityPayment.findMany({
          where: { settlementId: current.id },
        });
        return { settlement: current, payments, held: null };
      }
      if (current.status === "SKIPPED") {
        throw new MaturitySettlementNotReadyError(payCycleId, current.status);
      }

      // Rolling settlement — this is ONE WAVE. `isFinal` is decided purely by
      // the window: a wave that runs at/after `windowEndsAt` is the last one
      // (SETTLED, terminal); a wave while the window is still open is a PARTIAL
      // top-up (materialise what is owed NOW, stay non-terminal, so the next
      // cycle's close keeps settling this same settlement forward).
      const isFinal = current.windowEndsAt.getTime() <= Date.now();

      // ── CONSENT GATE (round 6 blocker) ──────────────────────────────────────
      // Finality and consent are checked TOGETHER, from the same locked read, and
      // BEFORE any computation, minting or escrow draw. A wave that would be
      // FINAL terminalises the settlement — it mints payment rows, consumes the
      // escrow reservation, and freezes `settledOwedByCreatorJson` (itself a
      // money-guard input the PATCH re-arm route reads). None of that may happen
      // against a settlement the brand has not consented to.
      //
      // The status filter in `settleMaturityOnClose` is NOT this gate: it is
      // status-shaped, while finality is window-shaped, so an ended-window
      // PENDING/PARTIAL row (sweep hasn't visited it yet) sailed through it and
      // was paid without ever passing through READY. See
      // CONSENTED_FINAL_MATURITY_WAVE_STATUSES for the full rule and evidence.
      //
      // Applies to EVERY caller, including the brand's own POST route. That is
      // deliberate and costs no user-facing flow: the payments page only renders
      // "Confirm top-up"/"Retry top-up" for READY/HELD, so there is no button
      // that reaches an ended-window PENDING/PARTIAL settlement. A direct POST in
      // that state would be a blind confirm of a figure the brand was never
      // shown, which is exactly what READY exists to prevent.
      if (
        isFinal &&
        !(CONSENTED_FINAL_MATURITY_WAVE_STATUSES as readonly string[]).includes(
          current.status,
        )
      ) {
        throw new MaturityFinalWaveNotConsentedError(payCycleId, current.status);
      }

      const delta = await computeMaturitySettlementDelta(payCycleId, tx);
      const owedCents = delta.totalDeltaCents;

      // Zero-delta wave while the window is still OPEN: a genuine no-op (nothing
      // new crossed a bonus/CPM tier since the last wave). Do NOT write — leave
      // the settlement's status and last snapshot untouched so a PARTIAL stays
      // PARTIAL and a PENDING stays PENDING, and no empty payment set is minted.
      if (owedCents === 0 && !isFinal) {
        return { settlement: current, payments: [] as PayCycleMaturityPayment[], held: null };
      }

      const brandEscrow = await tx.user.findUnique({
        where: { id: payCycle.brandId },
        select: { escrowEnabled: true },
      });
      const escrowEnabled = Boolean(brandEscrow?.escrowEnabled);

      let reservationOutcome: MaturitySettlementGateResult | null = null;
      if (escrowEnabled && owedCents > 0) {
        // Wave-aware gate: first wave creates the reservation, later waves GROW
        // the same (settlementId-unique) row by only this wave's shortfall.
        reservationOutcome = await evaluateMaturityWaveGate(tx, {
          brandId: payCycle.brandId,
          settlementId: current.id,
          owedCents,
        });
        if (reservationOutcome.outcome === "HELD") {
          // Fail-closed: this wave couldn't be funded. Flip HELD and leave it —
          // a brand top-up + retry (or the next close's wave) un-holds it. The
          // caller's cycle close is NEVER blocked by a held top-up.
          const heldSettlement = await tx.payCycleMaturitySettlement.update({
            where: { id: current.id },
            data: {
              status: "HELD",
              // Provenance, recorded in the SAME write that sets HELD so the
              // two can never disagree. The gate already knows exactly why it
              // refused; this used to be written only into the transient WARN
              // alert below and then discarded, leaving a queue of holds that
              // could not be triaged from the rows — FROZEN (needs an owner
              // unfreeze) was indistinguishable from INSUFFICIENT (needs a
              // brand top-up). See lib/escrow/maturity-held-reason.ts.
              heldReason: reservationOutcome.reason,
              heldAt: new Date(),
              entriesJson: delta.entries as unknown as Prisma.InputJsonValue,
              totalDeltaCents: delta.totalDeltaCents,
            },
          });
          return {
            settlement: heldSettlement,
            payments: [] as PayCycleMaturityPayment[],
            held: {
              owedCents: reservationOutcome.owedCents,
              availableCents: reservationOutcome.availableCents,
              shortfallCents: reservationOutcome.shortfallCents,
              reason: reservationOutcome.reason,
            },
          };
        }
      }

      // PROCEED (escrow-reserved, non-escrow brand, or a $0 final delta):
      // materialise a PENDING PayCycleMaturityPayment per creator with a
      // positive delta this wave. `escrowBacked` records provenance per row so
      // the dispatch path no longer has to infer it from the now multi-wave
      // shared reservation.
      const escrowBacked =
        reservationOutcome?.outcome === "PROCEED" && reservationOutcome.reservation != null;
      const payments: PayCycleMaturityPayment[] = [];
      for (const entry of delta.entries) {
        const info = await tx.creatorPayoutInfo.findUnique({
          where: {
            creatorId_brandId: { creatorId: entry.creatorId, brandId: payCycle.brandId },
          },
          select: { method: true },
        });
        const payment = await tx.payCycleMaturityPayment.create({
          data: {
            settlementId: current.id,
            originPayCycleId: payCycleId,
            brandId: payCycle.brandId,
            creatorId: entry.creatorId,
            amount: new Prisma.Decimal(entry.deltaCents)
              .div(100)
              .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP),
            currency: "USD",
            method: info?.method ?? "PAYPAL",
            status: "PENDING",
            escrowBacked,
          },
        });
        payments.push(payment);
      }

      // Consume the reservation via one real MATURITY_PAYOUT ledger entry per
      // wave — only when the gate above actually reserved/grew something. The
      // wave number is the count of this settlement's prior maturity ledger
      // entries + 1, read under this boundary lock.
      //
      // WHAT THE WAVE-SCOPED KEY DOES AND DOES NOT BUY (round 5, FIX 5). An
      // earlier revision of this comment claimed the key made "a retried settle
      // of the SAME wave a no-op". It CANNOT, and never did: `wave` is
      // recomputed from a LIVE count on every run, so a retry counts the entry
      // the first run wrote, derives wave N+1, and mints a key that has never
      // been used — the duplicate short-circuit inside
      // `postMaturityPayoutLedgerEntryInTx` is unreachable from this call site.
      //
      // The REAL idempotency is arithmetic, one layer up:
      // `computeMaturitySettlementDelta` nets every non-FAILED top-up already
      // paid out of its baseline, so a second run of the same settle computes
      // `owedCents === 0` and never reaches this block at all (a still-open
      // window returns early; an ended one falls through with no reservation
      // because the gate is guarded on `owedCents > 0`). The key's actual job is
      // to keep each genuinely NEW wave's draw distinct and auditable.
      if (reservationOutcome?.outcome === "PROCEED" && reservationOutcome.reservation) {
        const priorWaves = await tx.escrowLedgerEntry.count({
          where: {
            escrowAccountId: reservationOutcome.reservation.escrowAccountId,
            idempotencyKey: { startsWith: `maturity-settle:${current.id}:` },
          },
        });
        const wave = priorWaves + 1;
        const idempotencyKey = `maturity-settle:${current.id}:${wave}`;
        const posted = await postMaturityPayoutLedgerEntryInTx(tx, {
          escrowAccountId: reservationOutcome.reservation.escrowAccountId,
          settlementId: current.id,
          amountCents: owedCents,
          idempotencyKey,
          refType: "PayCycleMaturitySettlement",
          refId: current.id,
          memo: `Maturity top-up wave ${wave} for pay cycle ${payCycleId}`,
        });
        // Round 5 (FIX 4): a duplicate returns WITHOUT debiting the account or
        // the reservation. Per the paragraph above it is unreachable — the count
        // and the key are derived from each other under this same lock — but if
        // that ever stopped holding, swallowing it would mint payment rows
        // against a draw that never happened, i.e. a payout with no escrow
        // debit behind it. Raise and roll the whole wave back instead.
        if (posted.duplicate) {
          throw new DuplicateMaturityLedgerEntryError(
            idempotencyKey,
            `settle wave ${wave} for settlement ${current.id}`,
          );
        }
      }

      // Terminal status only once the window has ended; otherwise this wave paid
      // a top-up while the window is still open → PARTIAL (non-terminal, keeps
      // rolling on the next close). A final wave that paid $0 still SETTLES.
      const nextStatus = isFinal ? "SETTLED" : "PARTIAL";
      const settledSettlement = await tx.payCycleMaturitySettlement.update({
        where: { id: current.id },
        data: {
          status: nextStatus,
          // Leaving HELD — clear the provenance in the SAME write, so a stale
          // reason can never outlive the hold it explained. `heldAt != null`
          // therefore means "currently held", not "was held once".
          heldReason: null,
          heldAt: null,
          ...(isFinal ? { settledAt: new Date() } : {}),
          entriesJson: delta.entries as unknown as Prisma.InputJsonValue,
          // THIS WAVE'S INCREMENTAL DELTA, never the settlement's running total
          // (round 5, FIX 2). Same caveat as `entriesJson` below: the baseline
          // nets out everything already paid, so a final wave that owed nothing
          // new writes 0 here even when earlier waves paid hundreds of dollars.
          // Correct for READY/HELD ("confirm/retry THIS much"); NOT a settled
          // total. Anything reporting "settled: $X" must use
          // `sumMaturityPaidCentsBySettlement` instead.
          totalDeltaCents: delta.totalDeltaCents,
          // Round 3 (B1): freeze the per-creator owed ceiling at TERMINALITY.
          // `entriesJson` above is this wave's INCREMENTAL delta (`[]` on a
          // final wave that owed nothing new), so it cannot serve as the
          // ceiling; this is the CUMULATIVE owed from the same baselines. After
          // SETTLED no wave ever mints again, so the PATCH re-arm guard reads
          // this frozen figure instead of a live recompute that would keep
          // climbing with view counts. Written INSIDE this boundary-locked tx,
          // so it is atomic with the status flip.
          //
          // SCOPE OF THAT ATOMICITY CLAIM (round 4, MAJOR-1): it covers THIS
          // function's path only. `sweepMaturitySettlements` is the OTHER route
          // to terminality and writes the same column; it is separately
          // serialised under the SAME per-campaign boundary lock — see its own
          // doc comment. Neither claim covers the other.
          ...(isFinal
            ? {
                settledOwedByCreatorJson:
                  delta.owedByCreatorCents as unknown as Prisma.InputJsonValue,
              }
            : {}),
        },
      });

      return { settlement: settledSettlement, payments, held: null };
    },
    { timeout: 30_000, maxWait: 5_000 },
  );

  // Mirrors closePayCycle's post-commit ESCROW_CYCLE_HELD alert exactly (see
  // above): fired OUTSIDE the tx via the top-level `prisma` client, WARN not
  // ERROR — a HELD settlement is an expected, brand-fixable state (fund the
  // balance and retry the confirm), not an operator failure.
  if (result.held) {
    const { owedCents, availableCents, shortfallCents, reason } = result.held;
    await recordAlert({
      severity: "WARN",
      source: ALERT_SOURCES.PAY_CYCLE_MATURITY_SETTLE,
      code: ALERT_CODES.MATURITY_SETTLEMENT_HELD,
      message:
        reason === "FROZEN"
          ? `Maturity settlement for pay cycle ${payCycleId} HELD — brand ${payCycle.brandId}'s escrow account is FROZEN and cannot fund $${(owedCents / 100).toFixed(2)} owed. Requires owner unfreeze, not a top-up.`
          : `Maturity settlement for pay cycle ${payCycleId} HELD — brand ${payCycle.brandId}'s escrow balance ($${(availableCents / 100).toFixed(2)} available) is short by $${(shortfallCents / 100).toFixed(2)} of the $${(owedCents / 100).toFixed(2)} owed. Fund your balance and retry.`,
      entityType: "payCycle",
      entityId: payCycleId,
      context: {
        payCycleId,
        settlementId: result.settlement.id,
        brandId: payCycle.brandId,
        owedCents,
        availableCents,
        shortfallCents,
        reason,
      },
    });
  }

  return result;
}

export interface SettleMaturityOnCloseResult {
  /** settlementIds (one per prior origin cycle) a wave was attempted for. */
  attempted: string[];
  /** subset that a wave actually paid a top-up for this close (PARTIAL or SETTLED). */
  paid: string[];
  /** subset that came back HELD (unfunded) — left for a retry/next close. */
  held: string[];
  /** Round 6 — subset REFUSED by the consent gate: the window has ended, so a
   * wave here would be FINAL, but the settlement is still PENDING/PARTIAL
   * because the nightly sweep has not published it as READY for the brand to
   * confirm. Not an error and not a failure: the sweep resolves these on its
   * next run. Reported separately so "we deliberately did not pay this" is
   * never confused with "we tried and it blew up". */
  deferred: string[];
}

/**
 * Rolling settlement — the close-triggered wave driver (owner ruling 1: "from
 * the new cycle if it hits a view bonus / more CPM pay, it should show how much
 * extra that post gets paid out ... and new cycle"). When a pay cycle closes,
 * every prior maturity window of the SAME campaign that this driver is allowed
 * to advance gets one wave:
 *   - window still OPEN (PENDING/PARTIAL) → a PARTIAL wave pays what accrued
 *     since the last wave, materialising payment rows NOW and keeping the
 *     settlement non-terminal.
 *   - window already ENDED and HELD → the FINAL wave, marking it SETTLED. HELD
 *     is the "we tried and the escrow balance was short" state; re-attempting it
 *     on the next close is the whole point of the state.
 *   - window already ENDED and still PENDING/PARTIAL → REFUSED, reported as
 *     `deferred` (round 6). The status filter below cannot express this: it is
 *     status-shaped, and finality is window-shaped. `settleCycleMaturity`'s
 *     consent gate is what actually enforces it, from the same locked read that
 *     decides finality — see CONSENTED_FINAL_MATURITY_WAVE_STATUSES. Before that
 *     gate existed, such a row was driven straight to SETTLED here, minting
 *     payment rows and drawing escrow WITHOUT the brand ever confirming, purely
 *     because this driver reached it before the nightly sweep did.
 *
 * ── WHY `READY` IS NOT IN THAT SET (round 5, FIX 1) ────────────────────────
 * READY is an AUTHORIZATION state, not a retry state. The sweep sets it when a
 * window ends owing a positive top-up, and the brand's payments page renders a
 * "Confirm top-up" button against it — that click is the brand's consent to move
 * the money. Including READY here auto-confirmed it: a brand deliberately NOT
 * clicking because they dispute the $400 figure would have had the next
 * scheduled close mint the payment rows, draw the $400 from escrow, and flip the
 * settlement SETTLED anyway. The consent step must be reachable only by the
 * brand, so a READY settlement is left completely untouched by this driver and
 * sits inert until someone clicks (the nightly sweep does not advance it either
 * — it only scans PENDING/PARTIAL). Do not re-add it to the filter below.
 *
 * Runs OUTSIDE (after) the closing cycle's own committed tx — one independent
 * boundary-locked `settleCycleMaturity` tx per origin settlement — so a crash
 * partway leaves the rest for the next close or the nightly sweep (idempotent
 * by construction: each wave's baseline nets out everything already paid, and
 * the escrow consume is wave-keyed).
 *
 * Deliberately EXCLUDES the just-closed cycle's OWN freshly-opened PENDING
 * settlement (`payCycleId != closingPayCycleId`): its window just opened, so
 * its accrual belongs to the NEXT close, not this one. Terminal settlements
 * (SETTLED/SKIPPED) are filtered out at the query. A per-origin failure is
 * isolated and logged — one bad prior settlement never blocks the others or
 * the close that triggered this.
 */
export async function settleMaturityOnClose(
  campaignId: string,
  closingPayCycleId: string,
): Promise<SettleMaturityOnCloseResult> {
  const priorSettlements = await prisma.payCycleMaturitySettlement.findMany({
    where: {
      payCycleId: { not: closingPayCycleId },
      // READY is deliberately ABSENT — see this function's doc comment. It is
      // the brand's own confirm-click state; auto-advancing it here removed
      // their consent. HELD stays: it is the retry-after-funding state.
      status: { in: ["PENDING", "PARTIAL", "HELD"] },
      payCycle: { campaignId },
    },
    select: { payCycleId: true },
    orderBy: { createdAt: "asc" },
  });

  const attempted: string[] = [];
  const paid: string[] = [];
  const held: string[] = [];
  const deferred: string[] = [];

  for (const row of priorSettlements) {
    attempted.push(row.payCycleId);
    try {
      const result = await settleCycleMaturity(row.payCycleId);
      if (result.held) {
        held.push(row.payCycleId);
      } else if (result.payments.length > 0) {
        paid.push(row.payCycleId);
      }
    } catch (err) {
      // Round 6 — the consent gate refusing a FINAL wave is EXPECTED FLOW, not a
      // failure. The status filter above is status-shaped while finality is
      // window-shaped, so this candidate set legitimately contains rows whose
      // window has since ended and which the nightly sweep has not yet published
      // as READY. Those must not be paid here (that was the blocker), and must
      // not be logged as errors either — the sweep resolves them.
      if (err instanceof MaturityFinalWaveNotConsentedError) {
        deferred.push(row.payCycleId);
        continue;
      }
      // Isolated per origin cycle — a bad prior settlement (deleted cycle,
      // transient escrow error) must not abort the remaining waves or bubble
      // into the close that triggered this. The next close / nightly sweep
      // retries it.
      console.error(
        `[settleMaturityOnClose] wave for prior cycle ${row.payCycleId} (campaign ` +
          `${campaignId}, triggered by close of ${closingPayCycleId}) failed:`,
        err,
      );
    }
  }

  return { attempted, paid, held, deferred };
}

export interface MaturitySettlementSweepResult {
  scanned: number;
  readyCount: number;
  skippedCount: number;
  /** Rolling settlement — PARTIAL (or PENDING) rows whose window has now ended
   * and whose delta is fully covered by top-ups ALREADY paid across earlier
   * waves: nothing left to confirm, so the sweep marks them terminally SETTLED
   * rather than surfacing a "confirm $0.00" READY prompt. */
  settledCount: number;
}

/**
 * Nightly sweep (registered as the `maturity-settlement` worker cron) for
 * pay stack 3's settlement track. Finds every PENDING PayCycleMaturitySettlement
 * whose `windowEndsAt` has passed, recomputes its delta via
 * `computeMaturitySettlementDelta`, persists the `entriesJson`/`totalDeltaCents`
 * snapshot, and flips status to READY (there is a positive top-up for the
 * brand to confirm) or SKIPPED (the recompute found nothing owed — a
 * terminal no-action state, distinct from READY, so the brand-payments UI
 * never surfaces a "confirm $0.00" prompt).
 *
 * NO MINTING, NO MONEY MOVEMENT — mirrors `autoCreatePayCycles`'s own
 * "CREATION ONLY" guarantee for this track: THIS function never reserves escrow,
 * never creates a PayCycleMaturityPayment row, and never moves money.
 *
 * ── WHO ACTUALLY MOVES THE MONEY (round 5, FIX 1; corrected — the previous
 *    version of this paragraph claimed `settleCycleMaturity` was "invoked
 *    exclusively by the brand's own confirm click", which has been false since
 *    rolling settlement landed the close-triggered driver) ────────────────────
 * `settleCycleMaturity` is the sole minter, and it has TWO callers:
 *   1. POST /api/brand/pay-cycles/[id]/maturity-settle — the brand's own
 *      "Confirm top-up" / "Retry top-up" click.
 *   2. `settleMaturityOnClose`, run after every cycle close of the campaign.
 *
 * Which statuses each may advance — note this is now decided by the WINDOW as
 * well as the status (round 6), because finality is what makes consent matter:
 *   - PENDING / PARTIAL, window still OPEN — advanced by BOTH. Nothing is
 *     awaiting authorization, and a wave here only pays what has newly accrued
 *     while leaving the settlement non-terminal.
 *   - PENDING / PARTIAL, window ENDED — advanced by NEITHER. A wave here would
 *     be FINAL, and this settlement has never been published for the brand to
 *     confirm. `settleCycleMaturity`'s consent gate refuses it
 *     ({@link MaturityFinalWaveNotConsentedError}) and THIS sweep is the thing
 *     that resolves it, by moving it to READY/SETTLED/SKIPPED below. Until round
 *     6 the close driver paid these outright whenever it got there first — the
 *     race that decided whether consent was required at all.
 *   - HELD — advanced by BOTH. HELD means an earlier wave was authorized but the
 *     escrow balance was short; retrying it is the intended, expected behavior,
 *     which is exactly why a close re-attempts it automatically. (Caveat on
 *     HELD reached from an open-window auto-wave: see
 *     {@link MaturityFinalWaveNotConsentedError}'s KNOWN RESIDUE note.)
 *   - READY — advanced ONLY by caller 1. This is the state a window ends in when
 *     it owes a positive top-up, and the payments page renders a "Confirm
 *     top-up" button against it. It is an AUTHORIZATION state: a READY
 *     settlement sits inert — this sweep only scans PENDING/PARTIAL, and
 *     `settleMaturityOnClose` deliberately excludes it — until the brand clicks.
 *   - SETTLED / SKIPPED — terminal, advanced by nobody.
 *
 * So "there is no auto-confirm" holds for every FINAL wave except the HELD
 * retry, NOT as a blanket claim about `settleCycleMaturity`: waves on an OPEN
 * window auto-pay by design, and HELD genuinely does auto-advance on close.
 *
 * It is NOT, however, "read + persist a status only" (round 4, MAJOR-1): on a
 * TERMINAL outcome it also writes `settledOwedByCreatorJson`, which is a MONEY-
 * GUARD INPUT — the frozen per-creator ceiling the PATCH re-arm route reads
 * (`computeMaturitySettlementOwedCentsForCreator` → the terminal branch). An
 * earlier revision of this comment claimed "no transaction/lock: there is
 * nothing here to race against". That reasoning held while the sweep wrote only
 * status/entriesJson; it became FALSE the moment the frozen ceiling landed
 * here, and the gap was reproducible: the sweep decided SETTLED from a delta
 * read at T0, a view sync then moved the metrics, a PATCH re-arm took the
 * boundary lock and — still seeing PARTIAL — passed against the LIVE (now
 * higher) ceiling, and only then did the sweep write SETTLED plus a ceiling
 * frozen at the T0 figure. Result: two live payment rows covering books frozen
 * at half their total, i.e. exactly the double-cover the guard exists to close.
 *
 * SERIALISATION (the fix): each row's terminal DECISION and its WRITE run
 * inside ONE `prisma.$transaction` holding `acquirePayCycleBoundaryLock` on
 * that settlement's OWN campaign, with the delta RECOMPUTED inside that
 * transaction — so the value that decides the status and the value that gets
 * frozen come from the same locked read, and the PATCH guard can only observe
 * the before-state or the after-state, never the gap between them.
 *
 *  - PER CAMPAIGN, PER ROW — the lock is taken and released once per settlement
 *    (it is transaction-scoped, so COMMIT releases it). The sweep never holds
 *    one campaign's lock while processing another campaign's settlement, and
 *    never holds a lock across the whole scan.
 *  - NO NESTED-LOCK DEADLOCK — not because only one lock is ever held (that
 *    was the old claim here, and it was simply wrong: `closePayCycle` and
 *    `settleCycleMaturity` both go on to take the per-account escrow lock
 *    inside this same transaction, via `createEscrowReservationInTx` /
 *    `evaluateMaturityWaveGate`'s create-or-grow). Two locks ARE held. The
 *    reason there is no deadlock is that the ORDER is fixed repo-wide:
 *    BOUNDARY LOCK → ESCROW-ACCOUNT LOCK, never the reverse. Every party to
 *    the boundary lock (`closePayCycle`, `cancelHeldPayCycle`,
 *    `settleCycleMaturity`, the PATCH re-arm guard — which takes the boundary
 *    lock alone — and now this sweep) either takes it alone or takes it FIRST,
 *    and nothing that holds an escrow-account lock ever reaches for a boundary
 *    lock. Preserve that direction in anything added here. In particular
 *    `settleMaturityOnClose` runs its per-origin `settleCycleMaturity` waves
 *    AFTER `closePayCycle`'s transaction has committed and released, one
 *    independent locked transaction at a time — it never nests, and this sweep
 *    never calls it (or `settleCycleMaturity`) from inside its transaction.
 *  - RE-READ UNDER THE LOCK — the pre-lock scan below is only a candidate list.
 *    A concurrent wave may have terminalized a row (freezing ITS ceiling) in
 *    the gap, so the status is re-read inside the transaction and a row that is
 *    no longer PENDING/PARTIAL is left completely alone rather than being
 *    re-terminalized over a freshly-recomputed, higher ceiling.
 *    (`windowEndsAt` needs no such re-check: it is write-once at close and
 *    never updated afterwards.)
 *
 * Each row is evaluated independently and failures are isolated (a bad row
 * is logged and skipped rather than aborting the whole sweep) — this exactly
 * mirrors the per-campaign isolation in `autoCreatePayCycles` below. A row
 * skipped by the under-lock re-read, or lost to an error, counts toward
 * `scanned` but toward none of the outcome counters, and is simply re-evaluated
 * on tomorrow's run.
 */
export async function sweepMaturitySettlements(): Promise<MaturitySettlementSweepResult> {
  // Rolling settlement — scan BOTH still-open states whose window has ended:
  // PENDING (no wave ever paid) and PARTIAL (earlier waves paid top-ups while
  // the window was open). Both are flipped to their terminal window-end state.
  const due = await prisma.payCycleMaturitySettlement.findMany({
    where: { status: { in: ["PENDING", "PARTIAL"] }, windowEndsAt: { lte: new Date() } },
    // `payCycle.campaignId` is the boundary-lock key each row's transaction
    // takes below — the SAME key `settleCycleMaturity` and the PATCH re-arm
    // guard lock on for this settlement's cycle.
    select: { id: true, payCycleId: true, payCycle: { select: { campaignId: true } } },
  });

  let readyCount = 0;
  let skippedCount = 0;
  let settledCount = 0;

  for (const row of due) {
    try {
      // ONE boundary-locked transaction PER SETTLEMENT (round 4, MAJOR-1): the
      // terminal decision and the write of the money-guard input it implies
      // must be atomic w.r.t. the PATCH re-arm guard. Released at COMMIT, so
      // the next row starts from a clean slate and no lock spans the scan.
      const nextStatus = await prisma.$transaction(
        async (tx) => {
          // MUST be the FIRST statement in this tx, before any read acted on.
          await acquirePayCycleBoundaryLock(tx, row.payCycle.campaignId);

          // Re-read FRESH under the lock. A concurrent wave (a close-triggered
          // `settleMaturityOnClose`, or the brand's manual confirm) may have
          // terminalized this row — and frozen ITS OWN ceiling — since the
          // pre-lock scan. Re-terminalizing it here would overwrite that frozen
          // figure with a later recompute that has since climbed with views,
          // handing the re-arm guard headroom no wave will ever fill.
          const current = await tx.payCycleMaturitySettlement.findUnique({
            where: { id: row.id },
            select: { status: true },
          });
          if (!current) return null;
          if (current.status !== "PENDING" && current.status !== "PARTIAL") return null;

          // Recomputed INSIDE the lock, never trusting the pre-lock scan — so
          // the delta that decides `nextStatus` and the owed snapshot frozen
          // alongside it are the same locked read, exactly as
          // `settleCycleMaturity` recomputes its own authoritative delta.
          const delta = await computeMaturitySettlementDelta(row.payCycleId, tx);
          // Delta here is INCREMENTAL (baseline already nets out every non-FAILED
          // top-up paid so far). A positive remainder → READY for the brand to
          // confirm the final wave. Zero remainder splits on history: if top-ups
          // were already paid, the window ends terminally SETTLED (nothing left);
          // if nothing was ever owed, it is SKIPPED (never surface a $0 confirm).
          let next: "READY" | "SKIPPED" | "SETTLED";
          if (delta.totalDeltaCents > 0) {
            next = "READY";
          } else {
            const paid = await tx.payCycleMaturityPayment.findMany({
              where: { settlementId: row.id, status: { not: "FAILED" } },
              select: { id: true },
            });
            next = paid.length > 0 ? "SETTLED" : "SKIPPED";
          }
          await tx.payCycleMaturitySettlement.update({
            where: { id: row.id },
            data: {
              status: next,
              ...(next === "SETTLED" ? { settledAt: new Date() } : {}),
              entriesJson: delta.entries as unknown as Prisma.InputJsonValue,
              // INCREMENTAL remainder, not a settled total — and on the SETTLED
              // branch it is 0 BY CONSTRUCTION (that branch is only reached when
              // `delta.totalDeltaCents <= 0`). Reading it back as "settled: $X"
              // therefore always printed $0.00 for a window that paid across
              // waves; use `sumMaturityPaidCentsBySettlement` (round 5, FIX 2).
              totalDeltaCents: delta.totalDeltaCents,
              // Round 3 (B1): the sweep is the OTHER path to terminality (SETTLED
              // when earlier waves already paid and nothing is left; SKIPPED when
              // nothing was ever owed). Freeze the same per-creator owed ceiling
              // here too — otherwise a settlement that ended via the sweep would
              // reach the PATCH re-arm guard with a NULL snapshot and be refused by
              // the fail-closed branch even when a re-arm is legitimate.
              // Round 4 (MAJOR-1): this is a MONEY-GUARD INPUT, which is why the
              // whole decision now sits under the boundary lock above.
              ...(isTerminalMaturitySettlementStatus(next)
                ? {
                    settledOwedByCreatorJson:
                      delta.owedByCreatorCents as unknown as Prisma.InputJsonValue,
                  }
                : {}),
            },
          });
          return next;
        },
        { timeout: 30_000, maxWait: 5_000 },
      );
      // `null` = the under-lock re-read found the row gone or already terminal;
      // it counts toward `scanned` but toward no outcome, and needs no retry.
      if (nextStatus === "READY") readyCount++;
      else if (nextStatus === "SETTLED") settledCount++;
      else if (nextStatus === "SKIPPED") skippedCount++;
    } catch (err) {
      // Isolated per-row: one bad settlement (e.g. its pay cycle was deleted
      // out from under it) must not abort the rest of the sweep. Surfaced to
      // the caller (worker/index.ts) via a thrown alert-worthy error would
      // require aggregating; simplest safe behavior is log-and-continue, same
      // posture as autoCreatePayCycles' per-campaign try/catch below.
      console.error(
        `[sweepMaturitySettlements] failed for settlement ${row.id} (payCycle ${row.payCycleId}):`,
        err,
      );
    }
  }

  return { scanned: due.length, readyCount, skippedCount, settledCount };
}

/**
 * Daily auto-creation sweep (registered as the `auto-pay-cycles` worker cron).
 * For every brand program campaign with `payCycleFrequency` set, ensure an
 * OPEN pay cycle covering "now" exists. The NEXT cycle is created by the
 * first run on or after the previous cycle's periodEnd (creation does not
 * depend on the previous cycle being closed).
 *
 * Guarantees:
 *  - CREATION ONLY — never closes a cycle, never creates or sends a Payment.
 *    Closing stays a manual brand action (closePayCycle), so this sweep can
 *    never pay anyone.
 *  - Never overlaps ANY existing cycle of the campaign (manual and CUSTOM
 *    cycles win): the window starts at or after the MAX periodEnd across all
 *    cycles, and a future-dated manual cycle pauses auto-creation entirely
 *    until it ends (the next auto cycle then starts at its periodEnd).
 *  - Idempotent per day: the created window always covers now, so a re-run
 *    finds `lastEnd > now` and creates nothing.
 *  - Campaigns with payCycleFrequency null are untouched.
 *  - Window math (anchor alignment + legacy rolling behavior) lives in
 *    nextAutoCycleWindow (lib/pay-cycle-dates.ts).
 */
/**
 * Ensure THIS brand's program campaign has automatic pay cycles by DEFAULT
 * and an OPEN cycle covering "now" (owner directive: "by default it should
 * be automatic ... You can add pay cycles manually if you want").
 *
 *  - A null payCycleFrequency on the brand's OWN program campaign is lazily
 *    defaulted to MONTHLY anchored on the 1st and PERSISTED, so the cycle
 *    settings editor shows exactly what will mint. An explicit value the
 *    brand picked (including CUSTOM, the opt-out: one-off hand-made windows
 *    only) is never overridden.
 *  - Minting reuses the sweep's exact rules below: never overlaps any
 *    existing cycle (manual/CUSTOM cycles win, a future-dated manual cycle
 *    pauses auto-creation), window always covers now, P2002 means another
 *    writer already minted it, CREATION ONLY (closing/paying stays manual).
 *  - Called synchronously from the payments-page GET so the creator roster
 *    (per-creator video gallery + matching) always has a cycle to scope to,
 *    with no dependency on the worker's sweep cadence for the first cycle.
 */
export async function ensureBrandPayCycles(brandId: string): Promise<void> {
  const campaign = await getOrCreateBrandCampaign(brandId);

  // Same guards as the sweep: only the brand's OWN program campaign mints
  // (a brand-linked, creator-owned fallback row must not), and archived
  // programs never mint.
  if (campaign.userId !== campaign.brandId || campaign.brandId !== brandId) {
    return;
  }
  if (campaign.archivedAt) return;

  let frequency = campaign.payCycleFrequency;
  let anchorDay = campaign.payCycleAnchorDay ?? null;
  if (frequency == null) {
    frequency = "MONTHLY";
    anchorDay = anchorDay ?? 1;
    await prisma.campaign.update({
      where: { id: campaign.id },
      data: { payCycleFrequency: frequency, payCycleAnchorDay: anchorDay },
    });
  }
  // CUSTOM (or any unknown value) is the opt-out — never auto-mint.
  if (
    frequency !== "WEEKLY" &&
    frequency !== "BIWEEKLY" &&
    frequency !== "MONTHLY" &&
    frequency !== "DAYS_OF_MONTH"
  ) {
    return;
  }

  const now = new Date();
  try {
    await prisma.$transaction(async (tx) => {
      // Serialize against a concurrent capture-extend on this campaign (and the
      // worker sweep): take the boundary lock FIRST, then read the CURRENT
      // latest periodEnd under it, so the window we mint starts from a boundary
      // no peer can move until this commits (panel C1). The lock is released at
      // COMMIT/ROLLBACK.
      await acquirePayCycleBoundaryLock(tx, campaign.id);
      const last = await tx.payCycle.findFirst({
        where: { campaignId: campaign.id },
        orderBy: { periodEnd: "desc" },
        select: { periodEnd: true },
      });
      const lastEnd = last?.periodEnd ?? null;
      if (lastEnd && lastEnd > now) return; // an open/future cycle already covers now

      const { periodStart, periodEnd } = nextAutoCycleWindow({
        frequency,
        lastEnd,
        now,
        anchorDay,
        anchorWeekday: campaign.payCycleAnchorWeekday ?? null,
        anchorDays: campaign.payCycleAnchorDays ?? null,
      });
      await createPayCycle(
        { campaignId: campaign.id, brandId, frequency, periodStart, periodEnd },
        tx,
      );
    });
  } catch (err) {
    // P2002 on (campaignId, periodStart): a concurrent request or the sweep
    // already minted this window — the cycle exists, which is the goal.
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2002"
    ) {
      return;
    }
    throw err;
  }
}

export async function autoCreatePayCycles(): Promise<void> {
  const campaigns = await prisma.campaign.findMany({
    where: {
      payCycleFrequency: { not: null },
      // Soft-archived campaigns must never mint new cycles (Codex review).
      archivedAt: null,
      brandId: { not: null },
    },
    select: {
      id: true,
      userId: true,
      brandId: true,
      payCycleFrequency: true,
      payCycleAnchorDay: true,
      payCycleAnchorWeekday: true,
      payCycleAnchorDays: true,
      payCycles: {
        orderBy: { periodEnd: "desc" },
        take: 1,
        select: { periodEnd: true },
      },
    },
  });

  const now = new Date();

  for (const campaign of campaigns) {
    if (!campaign.brandId || !campaign.payCycleFrequency) continue;

    // Auto-cycles exist ONCE per brand, on the brand's own program campaign
    // (userId === brandId). payCycleFrequency is propagated to creator-side
    // campaign copies for display (BRAND_CONTROLLED_KEYS in
    // app/api/brand/campaign), so without this guard every creator copy
    // would mint a duplicate cycle per period.
    if (campaign.userId !== campaign.brandId) continue;

    const frequency = campaign.payCycleFrequency;
    // CUSTOM (or any unknown value) never auto-rolls — custom cycles are
    // one-off windows created by hand (see lib/pay-cycle-dates.ts).
    if (
      frequency !== "WEEKLY" &&
      frequency !== "BIWEEKLY" &&
      frequency !== "MONTHLY" &&
      frequency !== "DAYS_OF_MONTH"
    ) {
      continue;
    }

    // Fast-path skip on the PRELOADED latest end (stale-tolerant): if it already
    // covers now, nothing to mint. The authoritative re-read happens under the
    // lock below, so a boundary a capture-extend just moved can't cause an
    // overlapping mint.
    const preloadEnd = campaign.payCycles[0]?.periodEnd ?? null;
    if (preloadEnd && preloadEnd > now) continue;

    const brandId = campaign.brandId;
    try {
      await prisma.$transaction(async (tx) => {
        // Serialize against a concurrent capture-extend on this campaign (panel
        // C1): lock FIRST, then re-read the CURRENT latest periodEnd under the
        // lock — the preloaded value may be stale w.r.t. a capture that moved
        // the boundary between the findMany above and here.
        await acquirePayCycleBoundaryLock(tx, campaign.id);
        const last = await tx.payCycle.findFirst({
          where: { campaignId: campaign.id },
          orderBy: { periodEnd: "desc" },
          select: { periodEnd: true },
        });
        const lastEnd = last?.periodEnd ?? null;
        if (lastEnd && lastEnd > now) return;

        // Because calculatePayCycleEntries uses `lt: periodEnd` (exclusive upper
        // bound), a window starting exactly at the previous periodEnd has no
        // overlap and no gap — the boundary millisecond belongs to the NEW cycle.
        const { periodStart, periodEnd } = nextAutoCycleWindow({
          frequency,
          lastEnd,
          now,
          anchorDay: campaign.payCycleAnchorDay ?? null,
          anchorWeekday: campaign.payCycleAnchorWeekday ?? null,
          anchorDays: campaign.payCycleAnchorDays ?? null,
        });
        await createPayCycle(
          { campaignId: campaign.id, brandId, frequency, periodStart, periodEnd },
          tx,
        );
      });
    } catch (err) {
      // P2002 on the (campaignId, periodStart) unique index added in
      // 20260521_pay_cycle_money_safety — another scheduler run (or the
      // multi-instance cron) already created this cycle (architecture
      // P1-10). Skip silently; the cycle exists, which is the goal.
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        continue;
      }
      throw err;
    }
  }
}
