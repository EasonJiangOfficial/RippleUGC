/**
 * lib/editor/earnings.ts — EDITOR PAY: RECORDED, NEVER PAID (owner spec Q13).
 *
 * ═══ ⛔ MONEY IS OFF IN THIS UNIT, AND THAT IS STRUCTURAL ═══════════════════
 * Q13: "Paid per job, Ripple pays them" — plus an explicit, non-negotiable build
 * order: ship the job/claim/delivery flow with earnings merely RECORDED, and put
 * actual money movement behind a flag that is OFF until the owner turns it on.
 *
 * So this module accrues a row and STOPS. There is deliberately:
 *   - NO payout call site. Not a disabled one, not a flag-guarded one, NONE.
 *     There is nothing here that could move money even if every flag in the
 *     process were flipped, because no payout rail is imported at all.
 *   - NO write of any status other than "RECORDED", and a CHECK constraint in
 *     20260730010000_editor_marketplace enforces that at the DATABASE level, so
 *     introducing PAYABLE/PAID requires a deliberate `ALTER TABLE` in a later,
 *     separately-reviewed payout unit.
 *   - NO touch of `PAYMENT_MODE`. Q13 is explicit that editor payouts must not
 *     become the reason someone flips it.
 *
 * `EDITOR_PAYOUTS_ENABLED` below is the flag, and it is a hard-coded `false`
 * rather than an env read ON PURPOSE: an env-driven flag can be turned on by
 * configuration in an environment nobody reviewed, whereas this one cannot
 * change without a code change, a diff, and a review. `assertPayoutsDisabled`
 * exists so the future payout unit has an obvious, greppable seam.
 *
 * ═══ ⛔ THIS IS NOT ESCROW AND MUST NEVER BECOME IT ═════════════════════════
 * `EscrowAccount` / `EscrowLedgerEntry` model BRAND-FUNDED CREATOR earnings —
 * Ripple holding a THIRD PARTY's money, which is the verified CA
 * escrow-licensing exposure behind the standing "never flip PAYMENT_MODE"
 * constraint. Paying an editor out of Ripple's OWN revenue for services rendered
 * is an ordinary contractor payment and a legally different thing.
 *
 * Mixing them corrupts BOTH audits: an escrow reconciliation would see entries
 * with no funding brand, and an editor-pay report would see brand float it has
 * no claim on. Hence a separate table, and NO import of any escrow module
 * anywhere in this file (asserted by lib/editor/__tests__/earnings.test.ts).
 *
 * ═══ IDEMPOTENCY ═══════════════════════════════════════════════════════════
 * `EditorEarning.editRequestId` is `@unique`. Recording is therefore idempotent
 * by CONSTRAINT, not by a prior read: a retried delivery transition collides
 * (P2002) and is swallowed as a no-op, so an editor can never be credited twice
 * for one job. Same discipline as `mintEditTask`'s unique-on-scheduledPostId.
 *
 * lib-only + WORKER-SAFE: Prisma only.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

type PrismaOrTx = typeof prisma | Prisma.TransactionClient;

/**
 * ⛔ THE PAYOUT KILL FLAG. Hard-coded `false` — see the header for why this is
 * not an env var. A later payout unit owns flipping it, together with the
 * `ALTER TABLE` that widens the EditorEarning status CHECK.
 */
export const EDITOR_PAYOUTS_ENABLED = false as const;

/**
 * The ONLY status this unit may ever write. Bounded at the DB level too
 * (`EditorEarning_status_recorded_only`).
 */
export const EDITOR_EARNING_STATUS_RECORDED = "RECORDED" as const;

/**
 * Which rate table priced an accrual, so a past accrual stays explainable after
 * a rate change. Same versioning discipline as `CREDIT_RATE_VERSION`.
 */
export const EDITOR_PAY_RATE_VERSION = 1;

/**
 * ⚠️ PROPOSED, NOT OWNER-CONFIRMED. Q13 says "paid per job" and gives NO figure.
 * $15.00 per delivered edit is a placeholder chosen only so the recording path is
 * exercisable end to end; it is flagged in the unit report as needing an owner
 * decision. Because nothing pays out, a wrong number here costs nothing today —
 * but it MUST be confirmed before the payout unit ships, and any correction
 * should ADD a rate version rather than edit this one.
 */
export const EDITOR_PAY_RATE_CENTS_V1 = 1500;

/** Price one delivered job, in whole cents. */
export function editorPayCents(
  version: number = EDITOR_PAY_RATE_VERSION,
): number {
  if (version === 1) return EDITOR_PAY_RATE_CENTS_V1;
  // Fails CLOSED: an unknown version is never silently free.
  throw new Error(`editorPayCents: unknown EDITOR_PAY_RATE_VERSION ${version}`);
}

/**
 * Guard for the future payout unit. Throws while payouts are off, so a payout
 * rail added later cannot run without deliberately removing this call.
 *
 * Nothing in THIS unit calls it — there is no payout path to guard. It exists as
 * a greppable seam.
 */
export function assertPayoutsDisabled(context: string): void {
  if (!EDITOR_PAYOUTS_ENABLED) return;
  throw new Error(
    `${context}: editor payouts are enabled but no reviewed payout rail exists. ` +
      `EDITOR_PAYOUTS_ENABLED must stay false until the payout unit ships.`,
  );
}

export interface RecordEditorEarningResult {
  /** False when an accrual already existed for this request (a retry). */
  readonly created: boolean;
  readonly earningId: string | null;
  readonly amountCents: number;
}

/**
 * Accrue one editor's pay for one DELIVERED request. RECORD ONLY.
 *
 * Called INSIDE the delivery transaction so "delivered" and "earned" commit
 * together — a crash between them cannot leave a delivered job that owes
 * nothing, or an accrual for a delivery that rolled back.
 *
 * A duplicate (P2002 on the unique `editRequestId`) is a no-op, NOT an error:
 * the delivery CAS may legitimately be retried, and an accrual that already
 * exists is the correct end state.
 */
export async function recordEditorEarningInTx(
  tx: Prisma.TransactionClient,
  input: {
    editorUserId: string;
    editRequestId: string;
    rateVersion?: number;
  },
): Promise<RecordEditorEarningResult> {
  const rateVersion = input.rateVersion ?? EDITOR_PAY_RATE_VERSION;
  const amountCents = editorPayCents(rateVersion);
  try {
    const row = await tx.editorEarning.create({
      data: {
        editorUserId: input.editorUserId,
        editRequestId: input.editRequestId,
        amountCents,
        rateVersion,
        // Never anything else. See the header and the DB CHECK.
        status: EDITOR_EARNING_STATUS_RECORDED,
      },
      select: { id: true },
    });
    return { created: true, earningId: row.id, amountCents };
  } catch (err) {
    if (isUniqueViolation(err)) {
      return { created: false, earningId: null, amountCents };
    }
    throw err;
  }
}

/**
 * Read-only earnings summary for an editor's own dashboard.
 *
 * MONEY-VISIBLE BUT MONEY-FREE IN EFFECT: it reports what has been RECORDED so
 * an editor can see what they have accrued. It is scoped to the editor's OWN
 * rows — the standing rule that "an editor never sees another org's or another
 * student's data, earnings, or pay" (lib/editor/auth.ts) still holds.
 */
export async function getEditorEarningsSummary(
  editorUserId: string,
  client: PrismaOrTx = prisma,
): Promise<{ totalCents: number; jobCount: number; paidOut: false }> {
  const agg = await client.editorEarning.aggregate({
    where: { editorUserId },
    _sum: { amountCents: true },
    _count: { _all: true },
  });
  return {
    totalCents: agg._sum.amountCents ?? 0,
    jobCount: agg._count._all,
    // Always false in this unit — nothing has been or can be paid.
    paidOut: false,
  };
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: string }).code === "P2002"
  );
}
