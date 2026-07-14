/**
 * User deletion — PRESERVE the financial audit trail (fix/delete-preserves-payments).
 *
 * A Payment is accounting/audit data: it must SURVIVE the deletion of the brand
 * or creator it references. Previously every user-deleting route called a plain
 * `prisma.user.delete()`, which threw a Postgres foreign-key RESTRICT (Prisma
 * P2003) for any user that had ever recorded a payment (Payment.brandId /
 * Payment.creatorId), run a pay cycle (PayCycle.brandId), or been paid in one
 * (PayCycleEntry.creatorId). In production that surfaced as a 500 — "delete
 * account / delete brand does nothing". The old app/api/admin/brands workaround
 * hard-DELETED the brand's Payment rows, which also wiped the payout history of
 * every creator that brand had paid (a Payment row carries BOTH ids).
 *
 * `deleteUserPreservingFinancials` deletes a user cleanly, in ONE transaction,
 * without destroying any Payment:
 *   1. Snapshot the deleted party's identity (email + name) onto the Payment
 *      rows it anchors — BEFORE its FK is nulled — so a detached Payment stays
 *      meaningful for accounting/audit.
 *   2. Hard-delete the user's OWN pay cycles (PayCycle.brandId). A pay cycle is a
 *      brand-owned container; deleting it cascades its entries / funding /
 *      payout-transfers / view-snapshots and SET NULLs payCycleId on any
 *      surviving Payment. This mirrors the established app/api/admin/brands
 *      pattern and is why PayCycle.brandId stays ON DELETE RESTRICT.
 *   3. Delete the user. The now-relaxed FKs SET NULL instead of blocking:
 *      surviving Payment.brandId / .creatorId detach (snapshots preserved), and
 *      this user's PayCycleEntry rows inside OTHER brands' cycles detach
 *      (creatorId → null, money amounts preserved so the brand's cycle total
 *      stays intact). Everything else the user owns cascades per the schema.
 *
 * Money-safety: like app/api/admin/brands, deletion is REFUSED while money is
 * in flight (a PROCESSING payout, or brand funds being collected / held), since
 * step 2 would cascade away the audit trail of money still moving. The caller
 * maps InFlightPayoutError → 409.
 */
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";

/**
 * Thrown when the user no longer exists (e.g. a concurrent double-delete raced
 * us between the existence check and the delete). Callers map this to 404 so a
 * double-submit is an idempotent no-op, never a 500.
 */
export class UserNotFoundError extends Error {
  constructor(userId: string) {
    super(`User ${userId} not found (already deleted?)`);
    this.name = "UserNotFoundError";
  }
}

/**
 * Thrown when the user is a brand with money still moving (a PROCESSING creator
 * payout, or brand funds being collected / held). Deleting would cascade away
 * the in-flight audit trail, so the caller must settle/cancel first. Callers map
 * this to 409.
 */
export class InFlightPayoutError extends Error {
  constructor(userId: string) {
    super(
      `User ${userId} has in-flight payouts — money is still moving to creators ` +
        `or being collected/held. Settle or cancel those pay cycles first.`,
    );
    this.name = "InFlightPayoutError";
  }
}

export interface DeleteUserResult {
  /** Payments where the user was the BRAND: snapshotted + detached (brandId → null). */
  paymentsDetachedAsBrand: number;
  /** Payments where the user was the CREATOR: snapshotted + detached (creatorId → null). */
  paymentsDetachedAsCreator: number;
  /** Brand-owned pay cycles hard-deleted (cascading their children). */
  payCyclesDeleted: number;
}

/**
 * Refuse deletion while the brand has money in flight — the pay-cycle hard-delete
 * would erase the audit trail of a payout still moving. Mirrors the guard in
 * app/api/admin/brands. Counts are scoped strictly to this user as the BRAND;
 * a creator-only user matches zero and always passes.
 *
 * Exported so a route can run it BEFORE its own pre-delete side effects (e.g.
 * cancelling a Stripe subscription), guaranteeing the delete is refused before
 * anything irreversible happens. {@link deleteUserPreservingFinancials} also
 * runs it internally (defense-in-depth), so calling it here is optional.
 */
export async function assertUserDeletable(userId: string): Promise<void> {
  const [inflightTransfers, inflightFunding] = await Promise.all([
    prisma.payoutTransfer.count({
      where: { payCycle: { brandId: userId }, transferStatus: "PROCESSING" },
    }),
    prisma.payCycleFunding.count({
      where: {
        brandId: userId,
        status: { in: ["PAYMENT_PROCESSING", "FUNDS_AVAILABLE"] },
      },
    }),
  ]);
  if (inflightTransfers > 0 || inflightFunding > 0) {
    throw new InFlightPayoutError(userId);
  }
}

/**
 * Delete a user while preserving their Payment (financial-audit) rows.
 *
 * The caller is responsible for authorization and for any non-DB side effects
 * (e.g. cancelling a Stripe subscription). Throws {@link UserNotFoundError} if
 * the user does not exist and {@link InFlightPayoutError} if money is in flight.
 */
export async function deleteUserPreservingFinancials(
  userId: string,
): Promise<DeleteUserResult> {
  // Money-safety guard runs before we mutate anything (mirrors admin/brands).
  await assertUserDeletable(userId);

  try {
    return await prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { id: true, email: true, name: true, brandName: true },
      });
      if (!user) throw new UserNotFoundError(userId);

      // 1. Snapshot identity onto the payments this user anchors, BEFORE the FK
      //    is SET NULL by the user delete below. A brand's display identity is
      //    its brandName (falling back to the personal name); a creator's is its
      //    name. Both sides carry the same email (it is the same account).
      const brandName = user.brandName ?? user.name ?? null;
      const asBrand = await tx.payment.updateMany({
        where: { brandId: userId },
        data: { deletedBrandEmail: user.email, deletedBrandName: brandName },
      });
      const asCreator = await tx.payment.updateMany({
        where: { creatorId: userId },
        data: { deletedCreatorEmail: user.email, deletedCreatorName: user.name },
      });

      // 2. Hard-delete the user's OWN pay cycles (brand-owned container). Cascades
      //    entries / funding / payout-transfers / view-snapshots and SET NULLs
      //    payCycleId on surviving payments. A creator-only user owns none.
      const cycles = await tx.payCycle.deleteMany({ where: { brandId: userId } });

      // 3. Delete the account. Surviving Payment.brandId / .creatorId and this
      //    user's PayCycleEntry.creatorId (in other brands' cycles) detach via
      //    ON DELETE SET NULL; everything else cascades.
      await tx.user.delete({ where: { id: userId } });

      return {
        paymentsDetachedAsBrand: asBrand.count,
        paymentsDetachedAsCreator: asCreator.count,
        payCyclesDeleted: cycles.count,
      };
    });
  } catch (err) {
    // Concurrent double-delete: the row vanished between findUnique and delete.
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2025"
    ) {
      throw new UserNotFoundError(userId);
    }
    throw err;
  }
}
