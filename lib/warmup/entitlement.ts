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
 */
export async function activateWarmupEntitlement(
  customerId: string,
  activation: WarmupEntitlementActivation,
): Promise<void> {
  const org = await resolveOrgForCustomer(customerId, "activate");
  if (!org) return;

  await prisma.warmupEntitlement.upsert({
    where: { brandId: org.id },
    create: {
      brandId: org.id,
      active: true,
      stripeSubscriptionId: activation.stripeSubscriptionId,
      stripePriceId: activation.stripePriceId,
      currentPeriodEnd: activation.currentPeriodEnd,
    },
    update: {
      active: true,
      stripeSubscriptionId: activation.stripeSubscriptionId,
      stripePriceId: activation.stripePriceId,
      currentPeriodEnd: activation.currentPeriodEnd,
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
