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
 * still contain creators who are INELIGIBLE for Connect (no onboarded account,
 * below the minimum). Those creators carry an `INELIGIBLE` `PayoutTransfer` row
 * that is NEVER sent to Stripe, so they can only be paid via the legacy lane —
 * we must NOT block them. We therefore block only when the creator's row exists
 * AND is not `INELIGIBLE` (i.e. a Stripe transfer is or was in flight for them),
 * which is exactly the double-pay condition.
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
  creatorId: string | null | undefined,
): Promise<boolean> {
  // Ad-hoc / legacy payments have no pay cycle — never Connect-managed.
  if (!payCycleId) return false;
  // A detached Payment (creator deleted → creatorId SET NULL) has no creator to
  // reconcile against a PayoutTransfer, so it can never be Connect-managed.
  if (!creatorId) return false;

  const transfer = await prisma.payoutTransfer.findUnique({
    where: { payCycleId_userId: { payCycleId, userId: creatorId } },
    select: { transferStatus: true },
  });

  // INELIGIBLE rows are never sent to Stripe — that creator is NOT paid via
  // Connect, so the legacy lane must stay open for them. Block every other state.
  return transfer !== null && transfer.transferStatus !== "INELIGIBLE";
}
