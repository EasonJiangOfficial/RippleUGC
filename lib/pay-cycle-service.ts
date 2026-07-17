import { prisma } from "@/lib/prisma";
import { Prisma, type PayCycle } from "@prisma/client";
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
} from "@/lib/site-settings";
import { brandHasUsableConnectFundingSource } from "@/lib/stripe/connect-funding";
import {
  prepareStripeConnectPayoutsForCycle,
  computeFundingPlan,
  CONNECT_PAYMENT_PROVIDER,
} from "@/lib/stripe/connect-payouts-worker";
import {
  previewWiseEligibilitySplit,
  type WiseEligibilitySplit,
} from "@/lib/payout/wise-eligibility";
import {
  enqueueWiseBatchPayout,
  WISE_PAYMENT_PROVIDER,
} from "@/lib/payout/wise-batch-queue";
import { acquirePayCycleBoundaryLock } from "@/lib/pay-cycle-boundary-lock";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";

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

  const kept: BrandScopedVideoEarningsPostRow[] = [];
  for (const rows of groups.values()) {
    let canonicalTs = rows[0].postedAt;
    for (const row of rows) {
      if (row.postedAt < canonicalTs) canonicalTs = row.postedAt;
    }
    // Eligible ONLY in the cycle whose window contains the canonical timestamp
    // (exclusive upper bound — a boundary timestamp belongs to the next cycle).
    if (canonicalTs >= params.periodStart && canonicalTs < params.periodEnd) {
      for (const row of rows) kept.push(row);
    }
  }
  return kept;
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
      bestViews: best.viewCount,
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
}): Promise<Map<string, LivePayCycleOwedEntry>> {
  const posts = await selectPayCycleVideoGroupRows({
    brandId: params.brandId,
    periodStart: params.periodStart,
    periodEnd: params.periodEnd,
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
    entries.set(creatorId, { creatorId, ...owedFromAggregate(agg) });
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
      // CPM earnings are their own entry line (never folded into basePay /
      // bonusPay); owed.totalPay already composes base/bonus + cpm + overrides.
      cpmPay: new Prisma.Decimal(owed.cpmPay),
      totalPay: new Prisma.Decimal(owed.totalPay),
    });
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
 * Which money lane a closing cycle routes through, decided ONCE before the close
 * tx from the brand's chosen `brandPayoutMethod` (read FRESH) + the relevant admin
 * kill switch + the brand's usable rail:
 *   - CONNECT       — the brand chose STRIPE_CONNECT, Connect is ON, and the brand
 *                     has a usable ACTIVE funding source (BYTE-IDENTICAL to the
 *                     pre-choice behaviour — the regression bar for every existing
 *                     brand, which defaults to STRIPE_CONNECT).
 *   - WISE_BATCH    — the brand chose WISE, the Wise lane is ON, and the brand has a
 *                     CONNECTED Wise integration (status re-checked live: a
 *                     soft-disconnect keeps creds but flips status).
 *   - LEGACY_MANUAL — anything else: no sentinel, no prep, no enqueue (the brand
 *                     pays each creator by hand via the manual Pay-Now lane).
 */
export type PayoutRoute = "CONNECT" | "WISE_BATCH" | "LEGACY_MANUAL";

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
): void {
  const expectedRoute = expectation?.expectedRoute;
  const expectedDebit = expectation?.expectedTotalDebitCents;
  const moneyMoves =
    currentAutoDebitCents !== null && currentAutoDebitCents > 0;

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
  if (!expectedRoute || expectedDebit == null) {
    throw new PayCycleCloseError("PREVIEW_REQUIRED", route, currentDebit);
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

async function maybePrepareStripeConnectPayouts(
  payCycleId: string,
  connectEnabled: boolean,
): Promise<void> {
  if (!connectEnabled) return;
  // Pass `skipEnabledCheck` — the decision (and the in-tx pre-stamp that depends
  // on it) was already made from the SAME captured `connectEnabled`, so prep must
  // not re-read and possibly diverge, which could strand the pre-stamped rows.
  await prepareStripeConnectPayoutsForCycle(payCycleId, {
    skipEnabledCheck: true,
  });
}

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
 * The check is intentionally FAIL-CLOSED and coarse (there is no per-video
 * durable pay record — PayCycleEntry stores per-creator aggregates only): it
 * throws on the first ambiguous collision and lists every one for the owner to
 * reconcile. It is a no-op for pure-native / standalone closes (no scheduled
 * parent ⇒ the old close never paid them) and issues NO extra query for them.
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
): Promise<ClosedPayCycle> {
  // Read once OUTSIDE the tx for the campaign id we lock on and a fast-fail
  // guard. The authoritative status re-check happens under the lock below.
  const payCycle = await prisma.payCycle.findUnique({
    where: { id: payCycleId },
  });

  if (!payCycle) throw new Error("Pay cycle not found");
  if (payCycle.status !== "OPEN") throw new Error("Pay cycle is not open");

  // F2: the route the assert binds against MUST be the one the close acts on — resolve
  // it ONCE. The route handler already resolved it (to gate act-as etc.) and threads it
  // here; a legacy caller with no opts resolves it internally exactly as before.
  const enforceBind = opts?.expectation !== undefined;

  // Capture the ROUTING decision ONCE, before the tx, and thread the SAME value
  // through both the in-tx pre-stamp below and the post-commit prep/enqueue. Reading
  // it twice could straddle a toggle flip and either re-open the double-pay window or
  // strand pre-stamped rows. The 3-way resolver reads the brand's chosen rail FRESH:
  //   - CONNECT: the global toggle is ON (read FRESH so an admin OFF routes new
  //     cycles to legacy immediately) AND this brand has a usable ACTIVE funding
  //     source (Codex F1) — otherwise a default-ON deploy would take the Connect lane
  //     for brands that cannot be debited, stranding every such cycle. Byte-identical
  //     to the pre-choice behaviour for the STRIPE_CONNECT default.
  //   - WISE_BATCH: the Wise kill switch is ON AND the brand has a CONNECTED Wise
  //     integration (an INDEPENDENT rail — never gated on stripeConnectEnabled).
  //   - LEGACY_MANUAL: anything else — no sentinel pre-stamp, no prep, no enqueue,
  //     exactly the pre-Connect behaviour (the brand pays each creator by hand).
  const route = opts?.route ?? (await resolvePayoutRoute(payCycle.brandId));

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
      if (current.status !== "OPEN") throw new Error("Pay cycle is not open");

      // Fix round 2: resolve the video-group rows ONCE under the lock — the exact
      // set this close will pay — and share them between the cutover guard and
      // the entry math, so the windowed read happens a SINGLE time in the tx.
      const resolvedRows = await selectPayCycleVideoGroupRows({
        brandId: payCycle.brandId,
        periodStart: payCycle.periodStart,
        periodEnd: payCycle.periodEnd,
        db: tx,
      });

      // MED-6 cutover guard: FAIL CLOSED (throw → roll back → zero side effects)
      // if a video this close would pay may already have been paid in a prior
      // CLOSED/PAID cycle under the old any-sibling-publishedAt qualification.
      await assertNoCutoverDoublePayForClose(payCycle, resolvedRows, tx);

      // Recompute the materialised entries IN THIS TX (calculatePayCycleEntries
      // is tx-aware since round 1) so they can't drift from the locked window,
      // reusing the rows resolved above (no second windowed read).
      await calculatePayCycleEntries(payCycleId, tx, resolvedRows);

      // Fix-round I (I-2): for a WISE_BATCH close, resolve the close-time Wise-eligible
      // SET + total ONCE under this lock, from the entries just recomputed. The eligible
      // creator IDs FREEZE which rows the batch may pay (stamped below); the total is
      // amount-bound in assertCloseMatchesPreview. Computed for EVERY WISE_BATCH close
      // (independent of enforceBind) because the freeze must happen even for a legacy/test
      // caller with no expectation — otherwise the pessimistic all-rows stamp returns.
      let wiseSplit: WiseEligibilitySplit | null = null;
      if (route === "WISE_BATCH") {
        wiseSplit = await previewWiseEligibilitySplit(
          payCycle.brandId,
          payCycleId,
          tx,
        );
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
        if (route === "CONNECT") {
          // Era-pin the preview exactly as prep/preview do (a re-close of an
          // OLD-era funding must not phantom NEW-era fee lines).
          const existingFunding = await tx.payCycleFunding.findUnique({
            where: { payCycleId },
            select: { achFeeCents: true },
          });
          const applyFees = existingFunding
            ? existingFunding.achFeeCents !== null
            : true;
          const plan = await computeFundingPlan(tx, payCycleId, applyFees);
          // A CONNECT close only debits when ≥1 creator is fundable; otherwise no
          // ACH debit fires (null ⇒ "no money moves" for the assert).
          currentAutoDebitCents =
            plan.fundableCount > 0 ? plan.totalFundingAmountCents : null;
        } else if (route === "WISE_BATCH") {
          // I-2: bind the Wise-eligible total resolved above (the amount the batch will
          // actually pay from the frozen set).
          currentAutoDebitCents = wiseSplit!.wiseEligibleTotalCents;
        }
        // Throws PayCycleCloseError on drift → rolls back this tx (zero side effects).
        // K-3: pass the close-time Wise SET digest (recomputed under the boundary lock from
        // the entries just recomputed) so the assert can require EXACT set equality.
        assertCloseMatchesPreview(
          route,
          opts?.expectation,
          currentAutoDebitCents,
          route === "WISE_BATCH" ? (wiseSplit?.digest ?? null) : null,
        );
      }

      const entries = await tx.payCycleEntry.findMany({
        where: { payCycleId },
        select: { creatorId: true, totalPay: true },
      });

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

      // #3 HARDENING (close-window double-pay): when this cycle will be
      // Connect-managed, PESSIMISTICALLY stamp the Connect sentinel provider on
      // EVERY still-legacy Payment row of the cycle INSIDE this close tx, before
      // prep runs post-commit. This slams the double-pay window shut from the
      // very first instant: the legacy PayPal/Wise/PATCH atomic claim requires
      // provider IN (null, PAYPAL/WISE), so a sentinel-stamped row can't be
      // claimed. Prep then UNLOCKS the ineligible creators' rows back to null
      // (legacy-payable) — see lockEligiblePaymentRows. No Stripe API call is
      // made here; this is a pure DB stamp.
      if (route === "CONNECT") {
        await tx.payment.updateMany({
          where: {
            payCycleId,
            status: { in: ["PENDING", "APPROVED"] },
            provider: null,
          },
          data: { provider: CONNECT_PAYMENT_PROVIDER },
        });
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

      return tx.payCycle.update({
        where: { id: payCycleId },
        // Fix-round I (I-3): persist the resolved route DURABLY on the cycle so no
        // downstream code has to infer it from a Payment's provider (which a FAILED manual
        // Wise payout or a re-PENDING'd row could spoof). The Wise retry endpoint gates on
        // payoutRoute === "WISE_BATCH"; a legacy cycle closed before this field existed is
        // NULL and treated as "not a Wise batch" (fail-closed).
        data: { status: "CLOSED", closedAt: new Date(), payoutRoute: route },
        include: { entries: { include: { creator: { select: { name: true, image: true } } } } },
      });
    },
    // The tx holds the boundary lock across calculatePayCycleEntries (reads
    // every post + upserts a row per creator) and a Payment write per creator;
    // on a large roster that can exceed Prisma's default 5s interactive-tx
    // timeout and abort a legitimate close. Give it 30s of run time and up to 5s
    // to acquire a pooled connection (HARDENING 4).
    { timeout: 30_000, maxWait: 5_000 },
  );

  // Post-commit lane work runs on a COMMITTED cycle — kept AFTER the tx so it never
  // holds the boundary lock. Uses the SAME captured `route` as the in-tx pre-stamp
  // above: CONNECT → DB-only prep; WISE_BATCH → enqueue the batch job; LEGACY →
  // nothing.
  //
  // STRAND-ON-PREP-FAILURE guard: the close tx has ALREADY committed (money is
  // not lost). But when Connect is on, every Payment row of this cycle was
  // sentinel-stamped STRIPE_CONNECT inside that tx, and prep is what creates the
  // funding/transfer rows AND unlocks ineligible creators back to the legacy
  // lane. If prep throws here the whole cycle is payable by NEITHER lane, with no
  // signal and no re-prep path. Record an operator alert BEFORE re-raising, so the
  // failure both surfaces to the caller (the throw) and is recoverable by ops.
  // recordAlert never throws, so the original error is always the one propagated.
  if (route === "CONNECT") {
    try {
      await maybePrepareStripeConnectPayouts(payCycleId, true);
    } catch (err) {
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
        code: ALERT_CODES.STRIPE_CONNECT_PREP_FAILED,
        message: `Stripe Connect prep FAILED after pay cycle ${payCycleId} was already CLOSED — its Payment rows are sentinel-locked to Connect but no funding/transfer rows exist, so the cycle is payable by neither lane until prep is re-run or reconciled by hand. ${err instanceof Error ? err.message : String(err)}`,
        error: err,
        entityType: "payCycle",
        entityId: payCycleId,
        context: {
          payCycleId,
          brandId: payCycle.brandId,
          error: err instanceof Error ? err.message : String(err),
        },
      });
      throw err;
    }
  } else if (route === "WISE_BATCH") {
    // Post-commit Wise batch enqueue, guarded EXACTLY like the Connect prep above:
    // the close tx already committed (money is safe) and stamped the cycle's rows
    // WISE. If the enqueue throws, no batch job runs — the rows stay PENDING+WISE
    // (still manually payable), but that would strand SILENTLY. Record an ops alert
    // BEFORE re-raising so the failure both surfaces to the caller and is durably
    // visible (the strand observer is the backstop). recordAlert never throws.
    try {
      await enqueueWiseBatchPayout(payCycleId);
    } catch (err) {
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.WISE_BATCH_PAYOUTS,
        code: ALERT_CODES.WISE_BATCH_ENQUEUE_FAILED,
        message: `Wise batch enqueue FAILED after pay cycle ${payCycleId} was already CLOSED — its Payment rows are sentinel-stamped WISE but no batch job was enqueued, so no automatic payout will run until this is re-enqueued or the creators are paid via the manual Wise lane by hand. ${err instanceof Error ? err.message : String(err)}`,
        error: err,
        entityType: "payCycle",
        entityId: payCycleId,
        context: {
          payCycleId,
          brandId: payCycle.brandId,
          error: err instanceof Error ? err.message : String(err),
        },
      });
      throw err;
    }
  }

  return closed;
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
