/**
 * Per-creator payout rail resolution — the SINGLE source of truth for which money
 * lane each creator's payment takes when a cycle closes.
 *
 * Model (owner ruling, 2026-07-23 — per-creator ONLY, no brand-level default):
 *   effective rail = BrandMembership.payoutRailOverride, exactly — no fallback.
 *   effective auto payout = BrandMembership.autoPayoutOverride === true, exactly —
 *     no fallback (null/false both mean "not auto-paid").
 * A creator with NO rail set (null) is manual REGARDLESS of auto payout, and a
 * creator with no auto-payout override is manual REGARDLESS of rail — both fail
 * safe (an unset field can only mean LESS money moves automatically, never more).
 * Once BOTH are set, the payment is gated by ITS rail's full prerequisites exactly
 * as the rail-level gates work (Wise: wiseAutoBatchEnabled kill switch + a
 * CONNECTED Wise integration; Stripe: stripeConnectEnabled kill switch + a usable
 * ACTIVE funding source). A payment whose rail's prerequisites fail falls to
 * LEGACY_MANUAL. A disabled lane NEVER reroutes money to the other rail.
 *
 * `User.brandPayoutMethod` / `User.brandAutoPayoutEnabled` are VESTIGIAL — the
 * columns are kept (zero-risk, no migration) but nothing in this module reads
 * them anymore. There is no brand-level default to inherit.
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

/**
 * The brand-facing rail choice persisted on User/BrandMembership.
 *
 * PAYPAL IS ABSENT ON PURPOSE — it is not an omission (verified 2026-07-26).
 * This type enumerates the rails that have an AUTOMATIC, close-time batch lane
 * in the LEGACY (non-escrow) router, and PayPal has never had one: there is no
 * PayPal analogue of the Wise batch lane or the Connect transfer lane for a
 * brand paying from its own credentials. The creator settings card states the
 * same rule from the other side — "PayPal has no automatic lane — choosing
 * PayPal PATCHes rail:null" (components/creator/PayoutInfoCard.tsx) — so a
 * creator on PayPal deliberately resolves LEGACY_MANUAL and is paid through the
 * brand's manual "Pay Now" action.
 *
 * This says NOTHING about escrow. Escrow-enabled brands do not close through
 * this resolver at all: `lib/escrow/disburse.ts` partitions candidates straight
 * off `CreatorPayoutInfo` and dispatches a real PAYPAL leg from Ripple's
 * PLATFORM credentials, gated by its own kill switch, launch gate and treasury
 * balance pre-check. PayPal is automatic THERE and manual-only HERE.
 *
 * ⚠️ Do NOT "fix" this by adding "PAYPAL" to the union. Doing so would start
 * routing real money down the brand-credentialed automatic path, which has no
 * implementation behind it and which the owner disabled on the brand side.
 */
export type BrandRail = "STRIPE_CONNECT" | "WISE";

/** The per-payment money lane a creator's payment resolves to at close. */
export type EffectiveLane = "CONNECT" | "WISE_BATCH" | "LEGACY_MANUAL";

/** The cycle-level route derived from the per-creator partition (MIXED = both lanes). */
export type CycleRoute = "CONNECT" | "WISE_BATCH" | "LEGACY_MANUAL" | "MIXED";

/**
 * The cycle-level lane-readiness facts, captured ONCE per resolution (fresh
 * kill-switch reads — money seam) and shared by every creator's rail decision.
 * No brand-level rail/auto-payout default lives here anymore (owner ruling,
 * 2026-07-23) — only the two lanes' READINESS, which every creator's OWN rail
 * choice is gated against.
 */
export interface RailFacts {
  /** stripeConnectEnabled (fresh) && a usable ACTIVE Connect funding source. */
  connectLaneReady: boolean;
  /** wiseAutoBatchEnabled (fresh) && a CONNECTED Wise integration (status live). */
  wiseLaneReady: boolean;
}

/** A creator's payout prefs (BrandMembership fields; null = not set — manual). */
export interface CreatorRailPrefs {
  rail?: BrandRail | null;
  autoPayout?: boolean | null;
}

/** The per-lane creator split for one cycle's payable creators. */
export interface RailPartition {
  connect: string[];
  wise: string[];
  /** Manual because a rail IS set and auto payout is ON, but that rail's
   *  prerequisites are unmet (lane not ready). */
  manual: string[];
  /**
   * Manual because a rail IS set but the creator's OWN auto-payout toggle is
   * OFF (or was never turned on) — resolved BEFORE any rail gating, so these
   * creators never even evaluate Wise/Stripe prerequisites. Disjoint from
   * `manual` and `unset`; the confirm-modal summary reports it separately
   * ("N manual (auto payout off)").
   */
  autoOff: string[];
  /**
   * Manual because the creator has NO rail set at all — regardless of their
   * auto-payout toggle. Disjoint from `manual` and `autoOff`; checked FIRST
   * (no rail ⇒ nothing else about this creator is even consulted). The
   * confirm-modal summary reports it separately ("N manual (no payout method
   * set)").
   */
  unset: string[];
}

/**
 * Pure per-creator rail decision — the creator's OWN setting, exactly, no
 * brand-level fallback (owner ruling, 2026-07-23):
 *   1. no rail set (null/undefined) ⇒ LEGACY_MANUAL immediately;
 *   2. effective auto payout = prefs.autoPayout === true (null/false ⇒ NOT
 *      auto-paid) ⇒ OFF forces LEGACY_MANUAL before any provider prerequisite
 *      is consulted;
 *   3. the chosen rail is gated by that rail's lane readiness. A not-ready
 *      lane forces LEGACY_MANUAL for exactly this creator — never a silent
 *      reroute to the other rail.
 */
export function resolveCreatorRail(
  prefs: CreatorRailPrefs | null | undefined,
  facts: RailFacts,
): EffectiveLane {
  const rail = prefs?.rail ?? null;
  if (rail === null) return "LEGACY_MANUAL";
  const autoPayout = prefs?.autoPayout === true;
  if (!autoPayout) return "LEGACY_MANUAL";
  if (rail === "WISE") {
    return facts.wiseLaneReady ? "WISE_BATCH" : "LEGACY_MANUAL";
  }
  return facts.connectLaneReady ? "CONNECT" : "LEGACY_MANUAL";
}

/**
 * Partition a cycle's payable creators into the lanes. Preserves input order
 * inside each lane; every creator lands in exactly one lane (unset, autoOff,
 * and manual are pairwise disjoint).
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
    unset: [],
  };
  for (const creatorId of creatorIds) {
    const prefs = prefsByCreator.get(creatorId) ?? null;
    const rail = prefs?.rail ?? null;
    if (rail === null) {
      partition.unset.push(creatorId);
      continue;
    }
    const autoPayout = prefs?.autoPayout === true;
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
 *  - no auto-lane creators → LEGACY_MANUAL, unconditionally. There is no
 *    brand-level default rail to fall back on (owner ruling, 2026-07-23) — a
 *    cycle with zero creators on an active lane pays nobody automatically,
 *    full stop.
 */
export function deriveCycleRoute(
  partition: Pick<RailPartition, "connect" | "wise">,
  _facts: RailFacts,
): CycleRoute {
  const hasConnect = partition.connect.length > 0;
  const hasWise = partition.wise.length > 0;
  if (hasConnect && hasWise) return "MIXED";
  if (hasConnect) return "CONNECT";
  if (hasWise) return "WISE_BATCH";
  return "LEGACY_MANUAL";
}

/**
 * Capture the lane-readiness facts ONCE (fresh kill-switch reads — the money
 * seam). BOTH lanes are always evaluated: any creator may set either rail, so
 * neither lane's readiness can be skipped. (Evaluation is not dependence: the
 * Wise lane's OUTCOME is still never a function of stripeConnectEnabled, and
 * vice versa.)
 *
 * Deliberately does NOT read `User.brandPayoutMethod` / `brandAutoPayoutEnabled`
 * (owner ruling, 2026-07-23) — those columns are vestigial; there is no
 * brand-level default for this function to surface.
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

  return { connectLaneReady, wiseLaneReady };
}

/**
 * Load the per-creator payout prefs (rail + auto-payout, set directly on the
 * membership — there is no brand-level default to "override") for
 * `creatorIds` under `db` (pass a tx to read INSIDE the close's boundary-locked
 * transaction). Creators without a BrandMembership row — or with both fields
 * null — are absent from the map; `resolveCreatorRail`/`partitionCreatorsByRail`
 * treat a missing entry identically to `{ rail: null, autoPayout: null }`
 * (unset ⇒ manual).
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
