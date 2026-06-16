/**
 * Guard: is THIS creator's payout for a pay cycle managed by Stripe Connect?
 *
 * A creator is paid via Stripe Connect for a cycle once `closePayCycle` /
 * `prepareStripeConnectPayoutsForCycle` has created a `PayoutTransfer` row for
 * (payCycleId, creatorId) — the transfer job pays creators off those rows. The
 * legacy PayPal/Wise payout routes (and the manual "mark as sent" PATCH) MUST
 * refuse to pay the still-PENDING legacy `Payment` row for such a creator, or
 * they would be paid twice (once via the Stripe transfer, once via the legacy
 * lane).
 *
 * Keyed PER CREATOR, not per cycle: a cycle can have a `PayCycleFunding` row yet
 * still contain creators who were INELIGIBLE for Connect (no onboarded account,
 * below the minimum) and therefore have NO transfer — those creators can only
 * be paid via the legacy lane, so we must NOT block them. The presence of the
 * creator's own `PayoutTransfer` row is exactly the double-pay condition.
 *
 * Fail-safe + flag-independent: when `STRIPE_CONNECT_ENABLED` is off no
 * `PayoutTransfer` rows ever exist, so this returns false for every creator and
 * the legacy flow is completely unaffected.
 *
 * NOTE (known gap, tracked with #118): the read here is not transactional with
 * the legacy route's atomic SENT claim. The robust race-close is to lock the
 * legacy `Payment` rows inside the SAME transaction that creates the
 * `PayoutTransfer` rows (prepareStripeConnectPayoutsForCycleTx); this guard is
 * then a fast-path/defense-in-depth check. Both are flag-gated OFF today.
 */
import { prisma } from "@/lib/prisma";

export async function isConnectManagedPayout(
  payCycleId: string | null | undefined,
  creatorId: string,
): Promise<boolean> {
  // Ad-hoc / legacy payments have no pay cycle — never Connect-managed.
  if (!payCycleId) return false;

  const transfer = await prisma.payoutTransfer.findUnique({
    where: { payCycleId_userId: { payCycleId, userId: creatorId } },
    select: { id: true },
  });

  return transfer !== null;
}
