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
 *   0. AUTHORITATIVE in-flight-money guard, run INSIDE the transaction (shares
 *      its snapshot with the destructive steps — see the money-safety note).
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
 * Money-safety: deletion is REFUSED (InFlightPayoutError → 409) while money is
 * moving, because both step 2 (pay-cycle hard-delete) and step 3 (user delete)
 * CASCADE PayoutTransfer / PayCycleFunding rows away. The guard covers the user
 * in BOTH roles:
 *   • as the BRAND that owns the cycle — its transfers cascade on the step-2
 *     pay-cycle hard-delete; and
 *   • as the PAYEE / creator — PayoutTransfer.user is ON DELETE Cascade, so the
 *     step-3 user.delete destroys the creator's own in-flight transfers. Without
 *     this arm a creator with a PROCESSING payout could be deleted mid-transfer,
 *     erasing the record of money in motion to them.
 *
 * Residual race (honest): the in-transaction guard runs under Prisma's default
 * READ COMMITTED isolation, so a payout row COMMITTED by a concurrent worker
 * AFTER our count statement but BEFORE our cascade-delete would not be seen and
 * could still be cascaded away. Moving the check inside the transaction narrows
 * that window from "route pre-check → whole transaction" to "in-tx count → in-tx
 * delete" (sub-millisecond). Fully closing it would require Serializable
 * isolation, which we avoid here so a data-heavy account delete can't fail with
 * serialization retries; the window is accepted, not ignored.
 */
import { prisma } from "@/lib/prisma";
import {
  Prisma,
  type PayoutTransferStatus,
  type PayCycleFundingStatus,
} from "@prisma/client";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import {
  lockCommunityRow,
  lockMembershipRow,
  withOpportunityTxRetry,
} from "@/lib/community/opportunities/lock-order";
import { forceDeclineMemberApplications } from "@/lib/community/opportunities/forced-decline";
import { acquireCreatorLifecycleLock } from "@/lib/creator-lifecycle-lock";

/**
 * PayoutTransfer states that represent money IN MOTION to a creator. PENDING (a
 * transfer row created and queued, funding already collected) and PROCESSING (a
 * Stripe transfer in flight) both mean a payout is committed and moving, so
 * cascading the row away would erase the record. INELIGIBLE (never paid),
 * TRANSFERRED / FAILED / REVERSED (terminal) are NOT blocked.
 */
const IN_FLIGHT_TRANSFER_STATUSES: PayoutTransferStatus[] = [
  "PENDING",
  "PROCESSING",
];

/**
 * PayCycleFunding states where the brand's money is committed and not yet
 * terminal: PAYMENT_PROCESSING (collection in flight), PAYMENT_SUCCEEDED (funds
 * collected, held by the worker through ACH settlement before disbursing —
 * connect-payouts-worker holds funding here), FUNDS_AVAILABLE (held, not yet
 * disbursed), and DISPUTED (an active chargeback — its audit trail must not be
 * cascaded away). PENDING (not yet collected), FAILED / REFUNDED (terminal) are
 * NOT blocked.
 */
const IN_FLIGHT_FUNDING_STATUSES: PayCycleFundingStatus[] = [
  "PAYMENT_PROCESSING",
  "PAYMENT_SUCCEEDED",
  "FUNDS_AVAILABLE",
  "DISPUTED",
];

/**
 * EditRequest statuses that mean "this job is still out with the editors", and
 * therefore block the creator's account delete (owner 2026-09-03: *"no
 * outstanding jobs pending"*).
 *
 * `EditRequest.status` is a TEXT column bounded by the `EditRequest_status_known`
 * CHECK to exactly four values (20260730010000_editor_marketplace:313), and this
 * is the NON-TERMINAL pair of them:
 *
 *   AVAILABLE  in the pool, unclaimed. BLOCKS — the creator has paid 4 credits
 *              for a cut they have not received.
 *   CLAIMED    an editor is working it right now, against a brief whose author
 *              is about to stop existing. BLOCKS.
 *   DELIVERED  finished. The owner ruling names this case explicitly: *"they can
 *              have editing jobs completed"*. Does NOT block.
 *   CANCELLED  terminal, and already refunded by the sweep. Does NOT block —
 *              terminal history must never wedge an account permanently shut,
 *              the same reasoning that keeps SETTLED/CANCELLED withdrawal
 *              requests out of the editor-side guard above.
 *
 * ⚠️ It is spelled out here rather than imported from
 * `lib/editor/requests.ts`'s identical `LIVE_EDIT_REQUEST_STATUSES` ONLY because
 * that module pulls in credits, notifications and alerts, and this one is on the
 * account-delete path in four routes. The two are asserted equal, and asserted
 * to cover every CHECK-allowed value, by
 * `lib/__tests__/user-delete-outstanding-edit-requests.test.ts` — so this copy
 * cannot silently drift and a FIFTH status cannot be added without a decision.
 */
const OUTSTANDING_EDIT_REQUEST_STATUSES: string[] = ["AVAILABLE", "CLAIMED"];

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
 * Thrown when the user still has money in flight — as the brand that owns a
 * funding/transfer, OR as the creator being paid by one. Deleting would cascade
 * away the in-flight audit trail, so the caller must settle/cancel first. Callers
 * map this to 409.
 */
export class InFlightPayoutError extends Error {
  constructor(userId: string) {
    super(
      `User ${userId} has in-flight payouts — money is still moving to/for this ` +
        `account or being collected/held. Settle or cancel those pay cycles first.`,
    );
    this.name = "InFlightPayoutError";
  }
}

/**
 * Escrow epic (U3 round 2) — thrown when the user (as a BRAND) has a real
 * EscrowAccount balance (available/pending/reserved > 0) or an OPEN
 * EscrowReservation. Both `EscrowAccount.brand` and `EscrowReservation.payCycle`
 * cascade on user delete (schema.prisma) — deleting straight through would
 * silently discard a real Ripple-held liability to this brand with NO
 * compensating REFUND_TO_BRAND ledger entry and no audit trail, and (for an
 * OPEN reservation) would cascade the reservation away without ever releasing
 * its hold. Refused (409): the owner must resolve the balance first (an admin
 * REFUND_TO_BRAND adjustment + withdrawal, or waiting for the reservation to
 * resolve) before the account can be deleted. This is the service-layer
 * backstop; U1's FK on `EscrowReservation.payCycle` is the DB-level backstop
 * for the reservation half — this check exists so the FAILURE MODE is a
 * clean typed 409 instead of a raw Postgres constraint violation, and so it
 * ALSO catches the settled-balance case an FK alone can't (a
 * zero-reservation account can still hold real
 * availableCents/pendingCents).
 *
 * Deliberately EXTENDS {@link InFlightPayoutError} (not a bare Error): every
 * existing caller (app/api/brand/delete, app/api/admin/brands,
 * app/api/admin/users) already narrows its catch block on
 * `instanceof InFlightPayoutError` → 409. Subclassing means this NEW failure
 * mode is handled correctly by all three with ZERO changes to those route
 * files — the `instanceof` check matches up the prototype chain, and each
 * route surfaces THIS error's own (escrow-specific) `.message`.
 */
export class EscrowFundsInFlightError extends InFlightPayoutError {
  constructor(
    userId: string,
    public readonly detail: {
      availableCents: number;
      pendingCents: number;
      reservedCents: number;
      openReservationCount: number;
    },
  ) {
    super(userId);
    this.name = "EscrowFundsInFlightError";
    this.message =
      `User ${userId} has escrow funds in flight — available=${detail.availableCents}c ` +
      `pending=${detail.pendingCents}c reserved=${detail.reservedCents}c, ` +
      `${detail.openReservationCount} OPEN reservation(s). Refund/withdraw the ` +
      `escrow balance and resolve any OPEN reservation before deleting this account.`;
  }
}

/**
 * D-5 — thrown when the user is an EDITOR who is still owed money: unpaid
 * `EditorEarning` rows (RECORDED or FAILED) or an OPEN `EditorWithdrawalRequest`.
 *
 * ⚠️ BOTH TABLES CASCADE ON THE EDITOR (`prisma/schema.prisma`:
 * `EditorEarning.editor` and `EditorWithdrawalRequest.editor` are
 * `onDelete: Cascade`), so before this guard the ordinary self-serve account
 * delete in Settings destroyed the entire record of what Ripple owed an editor
 * — no error, no alert, no audit trail. Note the deliberate asymmetry it was
 * hiding: `EditorEarning.request` is `onDelete: Restrict` specifically so an
 * accrual survives its EditRequest being tidied up ("deleting a request that
 * owes an editor money should FAIL LOUDLY, not silently erase the debt"). The
 * EDITOR side had no equivalent protection.
 *
 * REFUSING rather than flipping the FK to Restrict is deliberate: the flip is a
 * migration, and it would surface as a raw Postgres constraint violation (a
 * 500) instead of the clean typed 409 this produces — the same reasoning that
 * put {@link EscrowFundsInFlightError} in front of the escrow cascades.
 *
 * SUBCLASSES {@link InFlightPayoutError} for the same reason that one does:
 * `app/api/brand/delete`, `app/api/admin/users` and
 * `app/api/admin/brands` all already narrow their catch on
 * `instanceof InFlightPayoutError` → 409, so this new failure mode is handled
 * correctly by every one of them with ZERO changes to those route files.
 */
export class EditorEarningsUnpaidError extends InFlightPayoutError {
  constructor(
    userId: string,
    public readonly detail: {
      unpaidEarningCount: number;
      openWithdrawalCount: number;
    },
  ) {
    super(userId);
    this.name = "EditorEarningsUnpaidError";
    this.message =
      `User ${userId} is an editor who is still owed money — ` +
      `${detail.unpaidEarningCount} unpaid earning(s) and ` +
      `${detail.openWithdrawalCount} open withdrawal request(s). Deleting the ` +
      `account would CASCADE both away and destroy the record of the debt. ` +
      `Pay or forfeit the earnings and settle or cancel the withdrawal request ` +
      `first, then delete.`;
  }
}

/**
 * RUGC-B-P1-03 — the user is a CREATOR with an editing job still out with the
 * editors (AVAILABLE or CLAIMED).
 *
 * Unlike its siblings this is a TEMPORARY refusal, and the message says so: the
 * two Q14 sweeps in `lib/editor/request-sweep.ts` resolve every live request
 * inside the delivery window with no human action, after which the delete
 * succeeds. A COMPLETED history never reaches here — the owner ruled that
 * finished jobs must not block a delete.
 *
 * SUBCLASSES {@link InFlightPayoutError} for the same reason
 * {@link EditorEarningsUnpaidError} does: every delete route already narrows its
 * catch on the base class → 409, so this failure mode is handled correctly in
 * routes this change never touched.
 */
/**
 * A `Restrict` relation under the User cascade refused the delete (Postgres
 * P2003) AFTER every guard passed. The guards are the real fix; this is the
 * belt-and-braces mapping that stops any FUTURE Restrict from re-arming the
 * irreversible-then-fail sequence (Stripe already cancelled, then a 500).
 *
 * Lived in the creator self-delete route until that route was removed
 * (owner, 2026-09-03: *"Just get rid of the account deletion feature in its
 * entirety"*). It sits in the shared function now, so the admin user delete,
 * the admin brand delete and the brand self-delete all map it to 409 through
 * the {@link InFlightPayoutError} narrowing they already have.
 */
export class RecordsMustBeKeptError extends InFlightPayoutError {
  constructor(userId: string) {
    super(userId);
    this.name = "RecordsMustBeKeptError";
    this.message =
      "This account still has records that must be kept, so it cannot be " +
      "deleted automatically. Please contact support.";
  }
}

export class OutstandingEditRequestsError extends InFlightPayoutError {
  constructor(
    userId: string,
    public readonly detail: { outstandingCount: number },
  ) {
    super(userId);
    this.name = "OutstandingEditRequestsError";
    this.message =
      `User ${userId} still has ${detail.outstandingCount} editing job(s) in ` +
      `progress. Deleting the account now would strand work an editor may be ` +
      `part-way through. Wait for those jobs to be delivered, or cancel them ` +
      `from the editing page, then delete. Editing jobs that are already ` +
      `finished do not block the delete.`;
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
 * Count in-flight money for this user in BOTH roles and throw InFlightPayoutError
 * if any exists. Works against either the base client (route pre-check) or a
 * transaction client (authoritative in-tx check) — pass whichever.
 */
async function assertNoInFlightPayouts(
  client: Prisma.TransactionClient,
  userId: string,
): Promise<void> {
  const [brandCycleTransfers, payeeTransfers, funding] = await Promise.all([
    // The user as the BRAND owner of the cycle — these transfers cascade when we
    // hard-delete the brand's pay cycles (step 2).
    client.payoutTransfer.count({
      where: {
        payCycle: { brandId: userId },
        transferStatus: { in: IN_FLIGHT_TRANSFER_STATUSES },
      },
    }),
    // The user as the PAYEE / creator — PayoutTransfer.user is ON DELETE Cascade,
    // so user.delete (step 3) destroys these. This arm makes the "refused while
    // money is in flight" guarantee TRUE for creators, not just brands.
    client.payoutTransfer.count({
      where: {
        userId,
        transferStatus: { in: IN_FLIGHT_TRANSFER_STATUSES },
      },
    }),
    // The user as the BRAND whose funding is committed/held/disputed.
    client.payCycleFunding.count({
      where: {
        brandId: userId,
        status: { in: IN_FLIGHT_FUNDING_STATUSES },
      },
    }),
  ]);
  if (brandCycleTransfers > 0 || payeeTransfers > 0 || funding > 0) {
    throw new InFlightPayoutError(userId);
  }
  await assertNoEscrowFundsInFlight(client, userId);
  await assertNoUnpaidEditorEarnings(client, userId);
  await assertNoOutstandingEditRequests(client, userId);
}

/**
 * RUGC-B-P1-03 — the user (as a CREATOR) must have no OUTSTANDING editing job.
 *
 * Owner ruling 2026-09-03: *"creators should be able to delete their account if
 * they have no outstanding jobs pending, they can have editing jobs completed,
 * fix the relations"*. So a finished history does NOT block the delete — only
 * work still out with the editors does.
 *
 * The relations carry the other half: `EditRequest.creator` is `onDelete:
 * SetNull` (20260903150000_edit_request_creator_set_null), so a DELIVERED or
 * CANCELLED request DETACHES and survives, and the `EditorEarning` under it —
 * which is `onDelete: Restrict` on its request — is never touched. The editor
 * still gets paid. Under the old `Cascade` the delete could not complete at all:
 * it hit that Restrict and raised a P2003, AFTER the route had already cancelled
 * the user's Stripe subscription.
 *
 * This runs in the SAME shared guard as every other arm, so the route pre-check
 * refuses BEFORE anything irreversible happens — the ordering the route comment
 * already intends — and all four delete routes 409 with no edit of their own.
 *
 * ⚠️ WHY OUTSTANDING WORK BLOCKS RATHER THAN DETACHING TOO. An AVAILABLE or
 * CLAIMED request is a live obligation in both directions: the creator has paid
 * 4 credits for a cut they have not received, and an editor may be working it
 * right now against a brief whose author is about to stop existing. Detaching it
 * would strand the job in the pool with no one to deliver to. Refusing gives a
 * clean, actionable 409 instead, and the two Q14 sweeps
 * (`lib/editor/request-sweep.ts`) resolve the request on their own within the
 * delivery window, after which the delete succeeds.
 */
async function assertNoOutstandingEditRequests(
  client: Prisma.TransactionClient,
  userId: string,
): Promise<void> {
  const outstandingCount = await client.editRequest.count({
    where: { creatorUserId: userId, status: { in: OUTSTANDING_EDIT_REQUEST_STATUSES } },
  });
  if (outstandingCount > 0) {
    throw new OutstandingEditRequestsError(userId, { outstandingCount });
  }
}

/**
 * D-5 — the user (as an EDITOR) must not be owed anything before deletion.
 *
 * Run through the SAME {@link assertNoInFlightPayouts} both callers already use
 * — the route pre-check AND the authoritative in-transaction check — so one
 * guard covers every delete path with no edit to any route. That is the whole
 * reason it goes here rather than in the four callers.
 *
 * WHICH STATUSES BLOCK, AND WHY EACH:
 *   RECORDED   owed and payable. Obviously blocks.
 *   FAILED     ALSO owed. A definitive provider rejection does not cancel the
 *              debt — Ripple still has to pay it, and `lib/editor/payout.ts`'s
 *              `reinstateFailedEditorEarning` is how it re-enters the pool.
 *              Omitting FAILED here would leave the exact rows that are hardest
 *              to notice as the ones that silently vanish.
 *   PAID       the money already left; deleting the account does not un-send
 *              it. Does not block.
 *   FORFEITED  the editor lost it by design (owner 2026-08-15). Does not block.
 *
 * Withdrawal requests: only REQUESTED (open) blocks. SETTLED and CANCELLED are
 * terminal history and must never wedge an account permanently shut.
 */
async function assertNoUnpaidEditorEarnings(
  client: Prisma.TransactionClient,
  userId: string,
): Promise<void> {
  const [unpaidEarningCount, openWithdrawalCount] = await Promise.all([
    client.editorEarning.count({
      where: { editorUserId: userId, status: { in: ["RECORDED", "FAILED"] } },
    }),
    client.editorWithdrawalRequest.count({
      where: { editorUserId: userId, status: "REQUESTED" },
    }),
  ]);

  if (unpaidEarningCount > 0 || openWithdrawalCount > 0) {
    throw new EditorEarningsUnpaidError(userId, {
      unpaidEarningCount,
      openWithdrawalCount,
    });
  }
}

/**
 * Escrow epic (U3 round 2) — the user (as a BRAND) must have a clean escrow
 * slate before deletion: no real balance in any bucket, and no OPEN
 * reservation. A brand who was never escrow-enabled (no EscrowAccount row at
 * all) trivially passes. Run inside the SAME transaction/client as
 * {@link assertNoInFlightPayouts} so it shares its consistency guarantees.
 */
async function assertNoEscrowFundsInFlight(
  client: Prisma.TransactionClient,
  userId: string,
): Promise<void> {
  const account = await client.escrowAccount.findUnique({
    where: { brandId: userId },
    select: { availableCents: true, pendingCents: true, reservedCents: true },
  });
  if (!account) return; // never escrow-enabled / never funded — nothing to guard.

  const openReservationCount = await client.escrowReservation.count({
    where: { brandId: userId, status: "OPEN" },
  });

  if (
    account.availableCents > 0 ||
    account.pendingCents > 0 ||
    account.reservedCents > 0 ||
    openReservationCount > 0
  ) {
    throw new EscrowFundsInFlightError(userId, {
      availableCents: account.availableCents,
      pendingCents: account.pendingCents,
      reservedCents: account.reservedCents,
      openReservationCount,
    });
  }
}

/**
 * Route-level PRE-CHECK: refuse deletion before the caller runs any irreversible
 * side effect (e.g. cancelling a Stripe subscription), so a refusal never leaves
 * a half-torn-down account. This is a fast-fail convenience; the AUTHORITATIVE
 * check runs inside {@link deleteUserPreservingFinancials}'s transaction.
 */
export async function assertUserDeletable(userId: string): Promise<void> {
  await assertNoInFlightPayouts(prisma, userId);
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
  // Captured inside the tx (consistent snapshot) so we can alert AFTER the delete
  // commits — see the F3 orphan-alert note below.
  let orphanedPayoutAccount:
    | { stripeAccountId: string; country: string }
    | null = null;
  try {
    // (J8-2) withOpportunityTxRetry-wrap the whole delete so a transient
    // 40001/40P01 write-conflict/deadlock (e.g. lost against a concurrent
    // reassign of the same creator, or a community accept) RETRIES instead of
    // 500ing. P2025 (row vanished) is NOT retryable, so it propagates immediately
    // and the outer catch still maps it to UserNotFoundError (idempotent
    // double-delete). orphanedPayoutAccount is re-set on each attempt (before the
    // user.delete below), so only the committed attempt's value drives the
    // post-commit alert.
    const result = await withOpportunityTxRetry(() =>
      prisma.$transaction(
      async (tx) => {
        // (J8-2) Lifecycle lock FIRST — the SAME per-creator key the ultra
        // brand-reassign tx takes first. A reassign holds the departing
        // BrandMembership locks (its deleteMany) and wants User(creator)
        // (user.update); an account-delete of a creator with NO open apps reaches
        // user.delete holding no membership locks, then the ON DELETE CASCADE takes
        // those membership locks → a {membership ↔ User} deadlock. Serializing both
        // paths on this advisory lock (whoever wins runs to completion; the other
        // waits holding no row locks) removes the cycle.
        await acquireCreatorLifecycleLock(tx, userId);

        // 0. AUTHORITATIVE in-flight guard — inside the transaction so the count
        //    and the destructive cascade below are near-atomic (see the
        //    residual-race note in the module docstring).
        await assertNoInFlightPayouts(tx, userId);

        const user = await tx.user.findUnique({
          where: { id: userId },
          select: { id: true, email: true, name: true, brandName: true },
        });
        if (!user) throw new UserNotFoundError(userId);

        // F3 (cross-border payouts): the user.delete below cascades
        // ConnectedPayoutAccount, but the Stripe Express account it points at is
        // NOT torn down here (out of scope — and #830 must not block deletion).
        // Capture its id + immutable country now so we can alert operators to
        // deactivate the orphaned Stripe account once the delete commits.
        orphanedPayoutAccount = await tx.connectedPayoutAccount.findUnique({
          where: { userId },
          select: { stripeAccountId: true, country: true },
        });

        // 1. Snapshot identity onto the payments this user anchors, BEFORE the FK
        //    is SET NULL by the user delete below. A brand's display identity is
        //    its brandName (falling back to the personal name); a creator's is
        //    its name. Both sides carry the same email (it is the same account).
        const brandName = user.brandName ?? user.name ?? null;
        const asBrand = await tx.payment.updateMany({
          where: { brandId: userId },
          data: { deletedBrandEmail: user.email, deletedBrandName: brandName },
        });
        const asCreator = await tx.payment.updateMany({
          where: { creatorId: userId },
          data: { deletedCreatorEmail: user.email, deletedCreatorName: user.name },
        });

        // 2. Hard-delete the user's OWN pay cycles (brand-owned container).
        //    Cascades entries / funding / payout-transfers / view-snapshots and
        //    SET NULLs payCycleId on surviving payments. A creator-only user owns
        //    none.
        const cycles = await tx.payCycle.deleteMany({ where: { brandId: userId } });

        // 2b. Community Opportunities (codex #2 / J2-2): force-decline the
        //     departing creator's PENDING/ACCEPTED applications BEFORE the
        //     user.delete below SET-NULLs applicantId. Without this an ACCEPTED
        //     row survives as a "tombstone" (applicantId null) that the slot count
        //     would otherwise pin forever. Mirrors the roster-removal forced
        //     decline via the SHARED helper (no ad-hoc lock logic), under THE ONE
        //     LOCK ORDER — community FOR SHARE → applicant BrandMembership FOR
        //     UPDATE → opportunity FOR UPDATE → decline — so it serializes against
        //     a concurrent leader accept (which now locks the applicant membership
        //     FOR UPDATE, J2-1) and roster removal. Scoped to the communities
        //     where the creator has open apps, processed in sorted id order for a
        //     deadlock-free lock graph. The BrandMembership rows locked here are
        //     the same ones the user.delete cascade removes next (same tx holds
        //     the lock — no conflict). The applicant is being deleted, so there is
        //     NO post-commit notify (they no longer exist to be told); the
        //     descriptors are intentionally discarded.
        const openApps = await tx.communityOpportunityApplication.findMany({
          where: {
            applicantId: userId,
            status: { in: ["PENDING", "ACCEPTED"] },
          },
          select: { communityId: true },
          distinct: ["communityId"],
        });
        const affectedCommunityIds = Array.from(
          new Set(openApps.map((a) => a.communityId)),
        ).sort();
        for (const communityId of affectedCommunityIds) {
          await lockCommunityRow(tx, communityId);
          await lockMembershipRow(tx, communityId, userId);
          await forceDeclineMemberApplications(tx, {
            communityId,
            applicantId: userId,
            decidedByUserId: null,
          });
        }

        // 3. Delete the account. Surviving Payment.brandId / .creatorId and this
        //    user's PayCycleEntry.creatorId (in other brands' cycles) detach via
        //    ON DELETE SET NULL; everything else cascades.
        await tx.user.delete({ where: { id: userId } });

        return {
          paymentsDetachedAsBrand: asBrand.count,
          paymentsDetachedAsCreator: asCreator.count,
          payCyclesDeleted: cycles.count,
        };
      },
      // A financially- and content-heavy account (posts/videos/campaign cascades)
      // can take well over Prisma's 5s default interactive-transaction timeout;
      // exceeding it throws P2028 and rolls back — the exact 500 this task
      // removes. Give the whole delete room, and allow queueing for a connection.
      { timeout: 60_000, maxWait: 10_000 },
      ),
    );

    // F3: the delete committed. If the user had a Stripe Connect payout account,
    // its DB mirror is now gone but the Stripe Express account still exists —
    // alert operators to deactivate it. Best-effort (post-commit): an alert
    // failure must NOT turn a successful, already-committed deletion into a 500.
    if (orphanedPayoutAccount) {
      const orphan: { stripeAccountId: string; country: string } =
        orphanedPayoutAccount;
      try {
        await recordAlert({
          severity: "WARN",
          source: ALERT_SOURCES.STRIPE_CONNECT_PAYOUTS,
          code: ALERT_CODES.STRIPE_CONNECT_ACCOUNT_ORPHANED_ON_DELETE,
          message: `User ${userId} was deleted with a Stripe Connect payout account (${orphan.stripeAccountId}, country ${orphan.country}). Deactivate/deauthorize the orphaned Stripe Express account.`,
          context: {
            userId,
            stripeAccountId: orphan.stripeAccountId,
            country: orphan.country,
          },
        });
      } catch {
        // Swallow — deletion is already durable; the alert is an operator nicety.
      }
    }

    return result;
  } catch (err) {
    // Concurrent double-delete: the row vanished between findUnique and delete.
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2025"
    ) {
      throw new UserNotFoundError(userId);
    }
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2003"
    ) {
      throw new RecordsMustBeKeptError(userId);
    }
    throw err;
  }
}
