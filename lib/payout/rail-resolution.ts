/**
 * Per-creator payout rail resolution — the SINGLE source of truth for which money
 * lane each creator's payment takes when a cycle closes.
 *
 * Model (owner-approved, 2026-07-22):
 *   effective rail = BrandMembership.payoutRailOverride ?? User.brandPayoutMethod
 * then each payment is gated by ITS rail's full prerequisites exactly as the
 * rail-level gates work (Wise: wiseAutoBatchEnabled kill switch + a CONNECTED Wise
 * integration; Stripe: stripeConnectEnabled kill switch + a usable ACTIVE funding
 * source). A payment whose rail's prerequisites fail falls to LEGACY_MANUAL —
 * identical semantics to the pre-existing cycle-level fallback, just per payment.
 * A disabled lane NEVER reroutes money to the other rail.
 *
 * The pure core (resolveCreatorRail / partitionCreatorsByRail / deriveCycleRoute)
 * is deliberately I/O-free so the close tx, the funding preview, and the roster UI
 * all resolve rails from the SAME facts and can never disagree. The I/O helpers
 * below (resolveRailFacts / loadRailOverrides) are the only place the gates and
 * overrides are read.
 *
 * Concurrency note (extends the closePayCycle capture-once reasoning): the FACTS
 * (kill switches + prerequisites) are captured ONCE pre-tx per close; the
 * partition is computed ONCE inside the close tx from those facts + the overrides
 * and entries read under the boundary lock, then FROZEN durably (per-payment
 * `railAtClose` + the cycle's payoutRoute + one outbox row per active lane), so a
 * toggle flip or an override edit mid-close can neither re-open the double-pay
 * window nor re-partition an already-closed cycle.
 */
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";
import {
  getStripeConnectEnabled,
  getWisePayoutsEnabled,
} from "@/lib/site-settings";
import { resolveEffectivePayoutGate } from "@/lib/payout/launch-gate";
import { brandHasUsableConnectFundingSource } from "@/lib/stripe/connect-funding";

/** The brand-facing rail choice persisted on User/BrandMembership. */
export type BrandRail = "STRIPE_CONNECT" | "WISE";

/** The per-payment money lane a creator's payment resolves to at close. */
export type EffectiveLane = "CONNECT" | "WISE_BATCH" | "LEGACY_MANUAL";

/** The cycle-level route derived from the per-creator partition (MIXED = both lanes). */
export type CycleRoute = "CONNECT" | "WISE_BATCH" | "LEGACY_MANUAL" | "MIXED";

/**
 * The cycle-level lane-readiness facts, captured ONCE per resolution (fresh
 * kill-switch reads — money seam) and shared by every creator's rail decision.
 */
export interface RailFacts {
  brandDefault: BrandRail;
  /**
   * Brand-level "Auto payout" default (`User.brandAutoPayoutEnabled`). Effective
   * per creator = autoPayout override ?? this; effective FALSE forces the manual
   * bucket BEFORE any rail prerequisite is evaluated.
   */
  autoPayoutDefault: boolean;
  /** stripeConnectEnabled (fresh) && a usable ACTIVE Connect funding source. */
  connectLaneReady: boolean;
  /** wiseAutoBatchEnabled (fresh) && a CONNECTED Wise integration (status live). */
  wiseLaneReady: boolean;
}

/** A creator's brand-set payout prefs (BrandMembership overrides; null = inherit). */
export interface CreatorRailPrefs {
  rail?: BrandRail | null;
  autoPayout?: boolean | null;
}

/** The per-lane creator split for one cycle's payable creators. */
export interface RailPartition {
  connect: string[];
  wise: string[];
  /** Manual because the resolved rail's prerequisites are unmet (lane not ready). */
  manual: string[];
  /**
   * Manual because the creator's EFFECTIVE auto payout is OFF (owner toggle) —
   * resolved BEFORE any rail gating, so these creators never even evaluate
   * Wise/Stripe prerequisites. Disjoint from `manual`; the close treats
   * `manual ∪ autoOff` as the manual-payout bucket, the confirm-modal summary
   * reports them separately ("N manual (auto payout off)").
   */
  autoOff: string[];
}

/**
 * Pure per-creator rail decision:
 *   1. effective auto payout = prefs.autoPayout ?? brand default — OFF ⇒
 *      LEGACY_MANUAL immediately (no provider prerequisite is consulted);
 *   2. effective rail = prefs.rail ?? brand default, gated by that rail's lane
 *      readiness. A not-ready lane forces LEGACY_MANUAL for exactly this
 *      creator — never a silent reroute to the other rail.
 */
export function resolveCreatorRail(
  prefs: CreatorRailPrefs | null | undefined,
  facts: RailFacts,
): EffectiveLane {
  const autoPayout = prefs?.autoPayout ?? facts.autoPayoutDefault;
  if (!autoPayout) return "LEGACY_MANUAL";
  const chosen = prefs?.rail ?? facts.brandDefault;
  if (chosen === "WISE") {
    return facts.wiseLaneReady ? "WISE_BATCH" : "LEGACY_MANUAL";
  }
  return facts.connectLaneReady ? "CONNECT" : "LEGACY_MANUAL";
}

/**
 * Partition a cycle's payable creators into the lanes. Preserves input order
 * inside each lane; every creator lands in exactly one lane (autoOff and manual
 * are disjoint).
 */
export function partitionCreatorsByRail(
  creatorIds: readonly string[],
  prefsByCreator: ReadonlyMap<string, CreatorRailPrefs>,
  facts: RailFacts,
): RailPartition {
  const partition: RailPartition = {
    connect: [],
    wise: [],
    manual: [],
    autoOff: [],
  };
  for (const creatorId of creatorIds) {
    const prefs = prefsByCreator.get(creatorId) ?? null;
    const autoPayout = prefs?.autoPayout ?? facts.autoPayoutDefault;
    if (!autoPayout) {
      partition.autoOff.push(creatorId);
      continue;
    }
    const lane = resolveCreatorRail(prefs, facts);
    if (lane === "CONNECT") partition.connect.push(creatorId);
    else if (lane === "WISE_BATCH") partition.wise.push(creatorId);
    else partition.manual.push(creatorId);
  }
  return partition;
}

/**
 * Derive the CYCLE-level route from the partition:
 *  - both auto lanes populated → MIXED;
 *  - exactly one auto lane populated → that lane's route;
 *  - no auto-lane creators → the brand default rail's OWN resolution (byte-compat
 *    with the pre-per-creator behaviour: an empty/zero-eligible cycle on a ready
 *    default rail still closes as that rail's zero-eligible route, and an unready
 *    default rail still closes LEGACY_MANUAL).
 */
export function deriveCycleRoute(
  partition: Pick<RailPartition, "connect" | "wise">,
  facts: RailFacts,
): CycleRoute {
  const hasConnect = partition.connect.length > 0;
  const hasWise = partition.wise.length > 0;
  if (hasConnect && hasWise) return "MIXED";
  if (hasConnect) return "CONNECT";
  if (hasWise) return "WISE_BATCH";
  return resolveCreatorRail(null, facts);
}

/**
 * Capture the lane-readiness facts ONCE (fresh kill-switch reads — the money
 * seam). BOTH lanes are always evaluated: any creator may override to either
 * rail, so neither lane's readiness can be skipped on the brand default alone.
 * (Evaluation is not dependence: the Wise lane's OUTCOME is still never a
 * function of stripeConnectEnabled, and vice versa.)
 *
 * Each lane's predicate + short-circuit order is byte-identical to the
 * pre-existing single-rail `resolvePayoutRoute`:
 *   CONNECT — stripeConnectEnabled (fresh) → usable ACTIVE funding source.
 *   WISE    — launch gate (C2, fresh; a non-empty allowlist excluding the brand
 *             blocks BEFORE any switch read) → wiseAutoBatchEnabled (fresh) →
 *             CONNECTED integration (status re-checked live: a soft-disconnect
 *             keeps creds but flips status).
 */
export async function resolveRailFacts(brandId: string): Promise<RailFacts> {
  const brand = await prisma.user.findUnique({
    where: { id: brandId },
    select: { brandPayoutMethod: true, brandAutoPayoutEnabled: true },
  });

  // CONNECT lane (never launch-gated): toggle → funding probe.
  const connectLaneReady = (await getStripeConnectEnabled({ fresh: true }))
    ? await brandHasUsableConnectFundingSource(brandId)
    : false;

  // WISE lane: launch gate → auto-batch kill switch → CONNECTED integration,
  // in exactly that order (each stage read only when the prior one passed).
  let wiseLaneReady = false;
  const gate = await resolveEffectivePayoutGate(brandId, { fresh: true });
  if (gate.wiseAllowed && (await getWisePayoutsEnabled({ fresh: true }))) {
    const integration = await prisma.paymentIntegration.findFirst({
      // Status re-check is MANDATORY: a soft-disconnect retains creds but
      // flips status → DISCONNECTED, which must fall to the manual lane.
      where: { brandId, provider: "WISE", status: "CONNECTED" },
      select: { id: true },
    });
    wiseLaneReady = integration !== null;
  }

  return {
    brandDefault: brand?.brandPayoutMethod ?? "STRIPE_CONNECT",
    // Back-compat: a missing brand row (defensive) keeps auto payout ON —
    // existing behaviour, and the column default is true.
    autoPayoutDefault: brand?.brandAutoPayoutEnabled ?? true,
    connectLaneReady,
    wiseLaneReady,
  };
}

/**
 * Load the per-creator payout prefs (rail override + auto-payout override) for
 * `creatorIds` under `db` (pass a tx to read INSIDE the close's boundary-locked
 * transaction). Creators without a BrandMembership row — or with both overrides
 * null — inherit the brand defaults (absent from the map).
 */
export async function loadRailOverrides(
  brandId: string,
  creatorIds: readonly string[],
  db: Prisma.TransactionClient = prisma,
): Promise<Map<string, CreatorRailPrefs>> {
  if (creatorIds.length === 0) return new Map();
  const rows = await db.brandMembership.findMany({
    where: {
      brandId,
      creatorId: { in: [...creatorIds] },
      OR: [
        { payoutRailOverride: { not: null } },
        { autoPayoutOverride: { not: null } },
      ],
    },
    select: { creatorId: true, payoutRailOverride: true, autoPayoutOverride: true },
  });
  return new Map(
    rows.map((r) => [
      r.creatorId,
      { rail: r.payoutRailOverride, autoPayout: r.autoPayoutOverride },
    ]),
  );
}
