/**
 * POST /api/brand/escrow/deposit
 *
 * Creates a brand top-up into their EscrowAccount: a Stripe CARD PaymentIntent
 * (client confirms with the returned clientSecret) or an ACH us_bank_account
 * debit against the brand's already-connected BrandFundingSource (confirmed
 * off-session server-side — no clientSecret). See lib/escrow/deposits.ts for
 * the full lifecycle + the fee/ledger math.
 *
 * Gating: OWNER-only (money-moving, mirrors the manual PayPal/Wise "Pay Now"
 * routes) + `User.escrowEnabled` must be true. Spec §4.1 also names
 * `resolveEffectivePayoutGate` + the SiteSettings kill switches
 * (ESCROW_ENABLED / ESCROW_DEPOSITS_ENABLED) — those live in
 * lib/payout/launch-gate.ts, explicitly owned by U8 (not yet built). This
 * route gates on `escrowEnabled` alone for now (fail-closed by default —
 * every brand starts false); see the // TODO(U8) below for the follow-up.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { blockIfCommunityOrg } from "@/lib/community";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import {
  createEscrowDeposit,
  DepositIdempotencyKeyReusedError,
  InvalidDepositAmountError,
  NoActiveFundingSourceError,
  MIN_ESCROW_DEPOSIT_CENTS,
} from "@/lib/escrow/deposits";

const MAX_DEPOSIT_AMOUNT_CENTS = 100_000_000; // $1,000,000

const createDepositSchema = z.object({
  method: z.enum(["CARD", "ACH_DEBIT"]),
  amountCents: z
    .number()
    .int("amountCents must be an integer number of cents")
    .min(MIN_ESCROW_DEPOSIT_CENTS, `Minimum deposit is $${(MIN_ESCROW_DEPOSIT_CENTS / 100).toFixed(2)}`)
    .max(MAX_DEPOSIT_AMOUNT_CENTS, "Amount is too large"),
  // Caller-supplied (client-generated, e.g. a UUID) so a double-submit /
  // retried request can never create two PaymentIntents. Required — this is a
  // money-moving route.
  idempotencyKey: z.string().min(8).max(200),
});

export async function POST(req: NextRequest) {
  const { brandId, teamRole, error } = await requireBrandSession();
  if (error) return error;

  // Money-moving: an admin acting as this brand must never be able to fund
  // its escrow balance with the brand's money.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  // Money-moving: OWNER-only (mirrors app/api/brand/payments/[id]/payout/paypal).
  if (teamRole !== "OWNER") {
    return NextResponse.json(
      { error: "Only owners can fund the escrow balance" },
      { status: 403 },
    );
  }

  const communityBlocked = await blockIfCommunityOrg(brandId);
  if (communityBlocked) return communityBlocked;

  const brand = await prisma.user.findUnique({
    where: { id: brandId },
    select: { escrowEnabled: true },
  });
  // TODO(U8): once lib/payout/launch-gate.ts grows escrow awareness, also
  // check the fresh ESCROW_ENABLED / ESCROW_DEPOSITS_ENABLED kill switches
  // here (resolveEffectivePayoutGate-style) so an operator can halt deposits
  // without flipping every brand's escrowEnabled flag individually.
  if (!brand?.escrowEnabled) {
    return NextResponse.json(
      { error: "Escrow is not enabled for this brand yet." },
      { status: 403 },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = createDepositSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  try {
    const result = await createEscrowDeposit({
      brandId,
      method: parsed.data.method,
      amountCents: parsed.data.amountCents,
      idempotencyKey: parsed.data.idempotencyKey,
    });
    return NextResponse.json(
      {
        deposit: result.deposit,
        clientSecret: result.clientSecret,
      },
      { status: 201 },
    );
  } catch (err) {
    if (err instanceof InvalidDepositAmountError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    if (err instanceof DepositIdempotencyKeyReusedError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    if (err instanceof NoActiveFundingSourceError) {
      return NextResponse.json(
        {
          error:
            "No active bank account connected for ACH. Connect a bank account before making an ACH deposit.",
        },
        { status: 409 },
      );
    }

    console.error("[api/brand/escrow/deposit] create failed:", err);
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.API_BRAND_ESCROW_DEPOSIT,
      code: ALERT_CODES.ESCROW_DEPOSIT_FAILED,
      message: err instanceof Error ? err.message : String(err),
      error: err,
      entityType: "user",
      entityId: brandId,
      context: { brandId, method: parsed.data.method, amountCents: parsed.data.amountCents },
    });
    return NextResponse.json(
      { error: "Could not start the deposit. Please try again." },
      { status: 500 },
    );
  }
}
