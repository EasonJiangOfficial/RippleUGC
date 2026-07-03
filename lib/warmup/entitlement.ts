/**
 * VA-warmup ADD-ON entitlement — SERVER-AUTHORITATIVE helpers (VA product, #172).
 *
 * The warmup product is sold as a SEPARATE Stripe subscription (its own price,
 * STRIPE_WARMUP_PRICE_ID) on the org's existing Stripe customer. `WarmupEntitlement`
 * is the org-scoped gate the rest of the app reads:
 *   - the daily HUMAN warmup queue generates only for ACTIVE orgs, and
 *   - the shelved warmup BOT runs only for an org that is BOTH active AND has
 *     opted in (`botRunEnabled`) AND under the global WARMUP_FEATURE_ENABLED
 *     kill-switch (so it stays OFF by default — three independent gates).
 *
 * MONEY-SAFETY: `active` (and the Stripe id/price/period columns) are written
 * EXCLUSIVELY here, from the Stripe webhook. There is deliberately NO exported
 * helper that lets a user-facing route set `active` — a leader can only toggle
 * `botRunEnabled` (see setBotRunEnabled), which is inert unless `active`. So a
 * leader can never grant themselves warmup without the paid sub, and a VA can
 * never grant it at all.
 *
 * Server-only (imports prisma + feature flags).
 */
import { prisma } from "@/lib/prisma";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { WARMUP_FEATURE_ENABLED } from "@/lib/feature-flags";

/** Fields the webhook stamps when a warmup subscription becomes/stays active. */
export interface WarmupEntitlementActivation {
  stripeSubscriptionId: string;
  stripePriceId: string;
  currentPeriodEnd: Date | null;
  /**
   * The incoming Stripe subscription's `created` timestamp (Unix seconds → Date).
   * FRESHNESS KEY for the out-of-order guard: a genuinely newer subscription
   * always has a later `created`, regardless of billing interval. `null` when
   * unknown — a null-created activation can't be proven newer, so it never
   * displaces a live sub.
   */
  subscriptionCreatedAt: Date | null;
}

/**
 * MONEY-GATE predicate (pure, no I/O — unit-testable without the webhook route,
 * which can't always load in vitest). May a warmup ACTIVATE event flip the
 * entitlement ON?
 *
 *  - The subscription must be genuinely LIVE: status `active` or `trialing`
 *    (mirrors activatePro). An incomplete / incomplete_expired / unpaid /
 *    past_due sub must NOT grant the entitlement.
 *  - For a CHECKOUT-originated event, the session must also not be an unsettled
 *    async payment: `payment_status === "unpaid"` is rejected. `"paid"` and
 *    `"no_payment_required"` (a valid trial checkout with no immediate charge)
 *    are accepted. Non-checkout callers pass `undefined`/`null` → no gate.
 */
export function shouldActivateWarmupEntitlement(
  subscriptionStatus: string,
  checkoutPaymentStatus?: string | null,
): boolean {
  const statusActive =
    subscriptionStatus === "active" || subscriptionStatus === "trialing";
  const checkoutSettled =
    checkoutPaymentStatus === undefined ||
    checkoutPaymentStatus === null ||
    checkoutPaymentStatus !== "unpaid";
  return statusActive && checkoutSettled;
}

/**
 * Is this org entitled to the paid VA-warmup product (active add-on sub)?
 * The single billing gate for the human warmup queue. FAIL-CLOSED: any error /
 * missing row → not entitled.
 */
export async function isWarmupEntitled(brandId: string): Promise<boolean> {
  const row = await prisma.warmupEntitlement.findUnique({
    where: { brandId },
    select: { active: true },
  });
  return row?.active === true;
}

/**
 * Should the automated warmup BOT run for this org right now? THREE independent
 * gates, all required (so the bot is OFF by default):
 *   1. the org has an ACTIVE paid warmup entitlement,
 *   2. the leader has explicitly opted in (`botRunEnabled`), and
 *   3. the global WARMUP_FEATURE_ENABLED kill-switch is on.
 * FAIL-CLOSED on any missing piece.
 */
export async function warmupBotEnabledForOrg(brandId: string): Promise<boolean> {
  if (!WARMUP_FEATURE_ENABLED) return false;
  const row = await prisma.warmupEntitlement.findUnique({
    where: { brandId },
    select: { active: true, botRunEnabled: true },
  });
  return row?.active === true && row?.botRunEnabled === true;
}

/**
 * Given a set of candidate org ids, return the subset with an ACTIVE warmup
 * entitlement. Used by the daily queue generation to filter assignments to
 * paid orgs in a single query (no N+1).
 */
export async function activeWarmupBrandIds(
  brandIds: readonly string[],
): Promise<Set<string>> {
  if (brandIds.length === 0) return new Set();
  const rows = await prisma.warmupEntitlement.findMany({
    where: { brandId: { in: [...brandIds] }, active: true },
    select: { brandId: true },
  });
  return new Set(rows.map((r) => r.brandId));
}

/**
 * Resolve the org (brand/community User) that owns a Stripe customer id, or
 * null. Mirrors activatePro's multi-match guard: `stripeCustomerId` is @unique,
 * so >1 match is a data-integrity bug — refuse to act on an arbitrary org
 * (a wrong warmup grant/revoke is money-sensitive).
 */
async function resolveOrgForCustomer(
  customerId: string,
  op: string,
): Promise<{ id: string } | null> {
  const users = await prisma.user.findMany({
    where: { stripeCustomerId: customerId },
    select: { id: true },
  });
  if (users.length === 0) return null;
  if (users.length > 1) {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
      code: ALERT_CODES.STRIPE_MULTIPLE_USERS_PER_CUSTOMER,
      message: `${users.length} users share stripeCustomerId ${customerId} — refusing to ${op} warmup entitlement for an arbitrary org`,
      context: { customerId, userIds: users.map((u) => u.id), op },
    });
    return null;
  }
  return users[0];
}

/**
 * WEBHOOK ONLY. Turn the org's warmup entitlement ON (active) from an
 * active/trialing warmup subscription. Upserts the one-per-org row, stamping
 * the Stripe linkage. `botRunEnabled` is NOT touched — a re-activation must
 * preserve the leader's earlier opt-in choice (and a brand-new row defaults it
 * OFF, so the bot stays off until the leader explicitly opts in).
 *
 * OUT-OF-ORDER GUARD (money-safety): Stripe redelivers events for up to 3 days
 * and can deliver them out of order, so a LATE `activate` for an OLD (already
 * canceled) warmup subscription can arrive AFTER the org resubscribed on a NEWER
 * sub. Blindly overwriting `stripeSubscriptionId` with the stale one would
 * (a) mis-link the entitlement to a dead sub and (b) let the single-winner
 * `deactivateWarmupEntitlement` guard REVOKE the resubscribed (paying) org when
 * that OLD sub's cancellation lands. So when the row is ALREADY ACTIVE on a
 * DIFFERENT sub, we only adopt the incoming sub when it is newer-or-equal.
 *
 * ORDERING KEY = `subscriptionCreatedAt` (the Stripe subscription's `created`
 * timestamp). Period-end is the WRONG key: a stale OLDER *annual* sub can have a
 * later-or-equal `currentPeriodEnd` than a LIVE newer *monthly* sub, so ordering
 * by period-end would let a late activate for the old annual sub overwrite the
 * live sub id — after which that old sub's delete/unpaid event revokes a PAYING
 * org. A genuinely newer subscription ALWAYS has a later `created`, regardless of
 * billing interval, so `created` is interval-safe. We still persist
 * currentPeriodEnd for display/audit, but it is no longer the freshness key.
 *
 * NULL handling (fail-closed for the live sub): a `null` incoming created can't
 * be proven newer, so it never displaces a live sub on a DIFFERENT id. A `null`
 * stored created (older row / never stamped) is treated as unknown-oldest, so any
 * non-null incoming created is adopted. (Deactivate nulls the stored period-end
 * and leaves this row inactive, so an INACTIVE row is always freely re-activatable
 * by the next real subscription — the normal resubscribe path.)
 */
export async function activateWarmupEntitlement(
  customerId: string,
  activation: WarmupEntitlementActivation,
): Promise<void> {
  const org = await resolveOrgForCustomer(customerId, "activate");
  if (!org) return;

  const existing = await prisma.warmupEntitlement.findUnique({
    where: { brandId: org.id },
    select: {
      active: true,
      stripeSubscriptionId: true,
      subscriptionCreatedAt: true,
    },
  });

  // Guard ONLY the dangerous case: a live entitlement on a DIFFERENT sub id.
  // Same-sub re-activation is an idempotent refresh; an inactive row has no live
  // sub to protect (resubscribe). A brand-new row (no existing) just creates.
  if (
    existing?.active === true &&
    existing.stripeSubscriptionId !== null &&
    existing.stripeSubscriptionId !== activation.stripeSubscriptionId
  ) {
    const incoming = activation.subscriptionCreatedAt;
    const current = existing.subscriptionCreatedAt;
    // Adopt the incoming sub ONLY when it is provably newer-or-equal by created:
    // a non-null incoming, and either the stored created is unknown (null →
    // oldest) or incoming >= stored. A null incoming can never displace a live sub.
    const incomingIsNewerOrEqual =
      incoming !== null &&
      (current === null || incoming.getTime() >= current.getTime());
    if (!incomingIsNewerOrEqual) {
      console.warn(
        `[warmup/entitlement] activate skipped — incoming sub ${activation.stripeSubscriptionId} is not newer (by created) than the live sub ${existing.stripeSubscriptionId} for customer ${customerId} (out-of-order redelivery); keeping the live subscription to avoid a spurious single-winner revoke`,
      );
      return;
    }
  }

  await prisma.warmupEntitlement.upsert({
    where: { brandId: org.id },
    create: {
      brandId: org.id,
      active: true,
      stripeSubscriptionId: activation.stripeSubscriptionId,
      stripePriceId: activation.stripePriceId,
      currentPeriodEnd: activation.currentPeriodEnd,
      subscriptionCreatedAt: activation.subscriptionCreatedAt,
    },
    update: {
      active: true,
      stripeSubscriptionId: activation.stripeSubscriptionId,
      stripePriceId: activation.stripePriceId,
      currentPeriodEnd: activation.currentPeriodEnd,
      subscriptionCreatedAt: activation.subscriptionCreatedAt,
    },
  });
}

/**
 * WEBHOOK ONLY. Turn the org's warmup entitlement OFF (canceled/deleted warmup
 * subscription). SINGLE-WINNER guard: only deactivate when the event's
 * subscription id matches the entitlement's current `stripeSubscriptionId` —
 * so a stale/second warmup sub canceling can never revoke an org that resubscribed
 * on a newer sub (mirrors deactivatePro's `stripeSubscriptionId` guard). Leaves
 * `botRunEnabled` as-is (inert while inactive; preserved for a future resub).
 */
export async function deactivateWarmupEntitlement(
  customerId: string,
  subscriptionId: string,
): Promise<void> {
  const org = await resolveOrgForCustomer(customerId, "deactivate");
  if (!org) return;

  const { count } = await prisma.warmupEntitlement.updateMany({
    where: {
      brandId: org.id,
      stripeSubscriptionId: subscriptionId,
      active: true,
    },
    data: { active: false, currentPeriodEnd: null },
  });

  if (count === 0) {
    console.warn(
      `[warmup/entitlement] deactivate skipped — sub ${subscriptionId} is not the current warmup subscription for customer ${customerId} (already inactive or a newer sub is live)`,
    );
  }
}

/**
 * Leader-facing opt-in toggle for the automated warmup bot. This is the ONLY
 * exported writer available to a user-facing route, and it writes ONLY
 * `botRunEnabled` — never `active`. Requires an ACTIVE entitlement: a leader
 * can't arm the bot without the paid subscription. Returns false when the org
 * has no active entitlement (nothing toggled).
 */
export async function setBotRunEnabled(
  brandId: string,
  enabled: boolean,
): Promise<boolean> {
  const { count } = await prisma.warmupEntitlement.updateMany({
    where: { brandId, active: true },
    data: { botRunEnabled: enabled },
  });
  return count > 0;
}

/** Read-only entitlement summary for a leader UI (never exposes money). */
export async function getWarmupEntitlementSummary(brandId: string): Promise<{
  active: boolean;
  botRunEnabled: boolean;
  currentPeriodEnd: Date | null;
}> {
  const row = await prisma.warmupEntitlement.findUnique({
    where: { brandId },
    select: { active: true, botRunEnabled: true, currentPeriodEnd: true },
  });
  return {
    active: row?.active === true,
    botRunEnabled: row?.botRunEnabled === true,
    currentPeriodEnd: row?.currentPeriodEnd ?? null,
  };
}
