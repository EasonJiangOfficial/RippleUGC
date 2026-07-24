/**
 * Escrow epic (U6) — the AUDITED manual adjustment tool (spec §4.4).
 *
 * This is the one break-glass path that can move an EscrowAccount balance
 * with no Stripe/Wise/PayPal event behind it, so every call here:
 *   - requires a non-empty `reason` (persisted as the ledger entry's memo),
 *   - requires the acting admin's user id (persisted as `createdById` — the
 *     ledger core REJECTS an ADJUSTMENT without it, see
 *     lib/escrow/ledger.ts `validateEntryShape`),
 *   - posts through `postLedgerEntry` (U1) — there is NO raw
 *     `prisma.escrowAccount.update` anywhere in this file. The balance
 *     change, the immutable ledger row, and the audit trail are the SAME
 *     write.
 *   - always files a SystemAlert (not just on failure) so the adjustment is
 *     visible in the ops alert feed with its actor/amount/reason, per spec
 *     "every adjustment alerts + is logged".
 *
 * No bulk mode by design (spec §"admin tools" — "this is the break-glass
 * tool ... no bulk mode"): one call == one brand == one signed amount == one
 * reason == one admin. The confirm-step UI lives in
 * app/admin/escrow/[brandId]/page.tsx; this module has no notion of a UI
 * step, it just refuses to post anything without a reason.
 */
import { randomUUID } from "crypto";
import { getOrCreateEscrowAccountInTx } from "@/lib/escrow/account";
import { postLedgerEntryInTx, type PostLedgerEntryResult } from "@/lib/escrow/ledger";
import { InvalidLedgerEntryError } from "@/lib/escrow/errors";
import { prisma } from "@/lib/prisma";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";

export interface PostManualEscrowAdjustmentInput {
  brandId: string;
  /** SIGNED cents — positive credits the brand's available balance, negative
   * debits it. Never zero. */
  amountCents: number;
  /** REQUIRED — the human-readable justification, persisted verbatim as the
   * ledger entry's memo (spec §4.4: "REQUIRED reason"). */
  reason: string;
  /** REQUIRED — the admin user performing the adjustment (spec §4.4: "actor
   * recorded in the ledger entry"). */
  adminUserId: string;
}

export class ManualAdjustmentReasonRequiredError extends Error {
  constructor() {
    super("A reason is required for a manual escrow adjustment.");
    this.name = "ManualAdjustmentReasonRequiredError";
  }
}

export class ManualAdjustmentAmountInvalidError extends Error {
  constructor(amountCents: unknown) {
    super(`amountCents must be a non-zero integer, got ${String(amountCents)}`);
    this.name = "ManualAdjustmentAmountInvalidError";
  }
}

/**
 * Post an audited manual ADJUSTMENT ledger entry for `brandId`.
 *
 * Lazily creates the brand's EscrowAccount if one doesn't exist yet (mirrors
 * the deposit-lifecycle backfill strategy, spec §2.6 — an admin correcting a
 * balance before the brand's first real deposit is a legitimate break-glass
 * case, e.g. seeding a goodwill credit).
 *
 * Idempotency: each call mints a fresh idempotency key (`adjustment:<uuid>`).
 * This is deliberately NOT keyed off the request body — a manual adjustment
 * has no natural retry key the way a webhook replay does, and the
 * confirm-step UI (one explicit submit per adjustment, no bulk mode) is the
 * safeguard against accidental double-posts, not idempotency dedup.
 */
export async function postManualEscrowAdjustment(
  input: PostManualEscrowAdjustmentInput,
): Promise<PostLedgerEntryResult> {
  const reason = input.reason.trim();
  if (!reason) {
    throw new ManualAdjustmentReasonRequiredError();
  }
  if (!Number.isInteger(input.amountCents) || input.amountCents === 0) {
    throw new ManualAdjustmentAmountInvalidError(input.amountCents);
  }
  if (!input.adminUserId) {
    // Defense-in-depth — the route's requireAdmin() gate should make this
    // unreachable, but postLedgerEntryInTx's own guard (InvalidLedgerEntryError
    // on a missing createdById) would otherwise be the first place this is
    // caught, deep inside a transaction. Fail fast with a clearer error.
    throw new InvalidLedgerEntryError("adminUserId is required to post an ADJUSTMENT");
  }

  const idempotencyKey = `adjustment:${randomUUID()}`;

  const result = await prisma.$transaction(async (tx) => {
    const account = await getOrCreateEscrowAccountInTx(tx, input.brandId);
    return postLedgerEntryInTx(tx, {
      escrowAccountId: account.id,
      brandId: input.brandId,
      type: "ADJUSTMENT",
      amountCents: input.amountCents,
      refType: "MANUAL_ADJUSTMENT",
      idempotencyKey,
      memo: reason,
      createdById: input.adminUserId,
    });
  });

  // Fire-and-forget, never throws (see lib/alerts/record.ts contract) — an
  // alert-recording hiccup must never make an already-committed, audited
  // ledger write look like it failed.
  await recordAlert({
    severity: "WARN",
    source: ALERT_SOURCES.API_ADMIN_ESCROW_ADJUST,
    code: ALERT_CODES.ESCROW_MANUAL_ADJUSTMENT,
    message: `Manual escrow adjustment: brand ${input.brandId} ${
      input.amountCents > 0 ? "+" : ""
    }${input.amountCents}c — "${reason}"`,
    context: {
      adminUserId: input.adminUserId,
      brandId: input.brandId,
      amountCents: input.amountCents,
      reason,
      ledgerEntryId: result.entry.id,
      escrowAccountId: result.account.id,
      balanceAfterCents: result.entry.balanceAfterCents,
    },
    entityType: "escrowAccount",
    entityId: result.account.id,
  });

  return result;
}
