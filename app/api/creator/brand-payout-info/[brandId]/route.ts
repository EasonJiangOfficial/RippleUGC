/**
 * GET    /api/creator/brand-payout-info/[brandId] — return the creator's own payout info for a brand
 * DELETE /api/creator/brand-payout-info/[brandId] — delete the record
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encrypt";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import {
  fingerprintDestination,
  recordPayoutInfoChange,
} from "@/lib/payout/creator-payout-info-audit";
import { resolveBrandAcceptedPayoutMethods } from "@/lib/payout/creator-payout-methods";

type PayoutDetails = {
  paypalEmail?: string;
  wiseEmail?: string;
  wisePaymentLink?: string;
  /**
   * Optional delivery currency for Wise payouts (uppercase ISO-4217), absent for
   * every creator who has not chosen one — which means USD. Written only by
   * POST /api/creator/brand-payout-info; declared here so this read surface
   * types the blob truthfully. `safeDecryptDetails` already returned the key at
   * runtime (it casts the whole parsed object), so naming it changes no
   * behaviour — it just stops the creator settings UI from having to widen the
   * type itself to read back what it saved.
   */
  wisePayoutCurrency?: string;
};

function safeDecryptDetails(encrypted: string): PayoutDetails {
  try {
    const raw = decrypt(encrypted);
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    return parsed as PayoutDetails;
  } catch {
    return {};
  }
}

type Params = { params: Promise<{ brandId: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // S1 (spec §6 invariant 1): block an admin act-as from reading this creator's decrypted
  // destination BEFORE any record read / decrypt.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const { brandId } = await params;

  // S1 / §6 invariant 7: membership check — the SAME 404 for a foreign brand (creator not
  // a member) AND an unknown brand, so this endpoint is not a brand-existence oracle and
  // never reads/decrypts a destination for a brand the creator has no relationship with.
  const membership = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId, creatorId: userId! } },
    select: { id: true },
  });
  if (!membership) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const record = await prisma.creatorPayoutInfo.findUnique({
    where: { creatorId_brandId: { creatorId: userId!, brandId } },
  });

  const brand = await prisma.user.findUnique({
    where: { id: brandId },
    select: { brandName: true, name: true },
  });
  const brandName = brand?.brandName ?? brand?.name ?? "Brand";

  // Which payout methods this brand can actually pay a creator over. Creators
  // must only be offered destinations that can receive money — otherwise the
  // brand is later sent to a "connect this provider" screen that, for PayPal,
  // has had no connect control since 2026-07-22.
  //
  // Resolved through the SHARED predicate rather than a local
  // `PaymentIntegration` query, because "the brand connected it" is only ONE of
  // the two ways a rail is payable: an escrow-enabled brand connects nothing and
  // is paid out of Ripple's own Wise/PayPal accounts. See
  // lib/payout/creator-payout-methods.ts. The POST that persists the creator's
  // choice enforces the SAME predicate, so this read and that write can never
  // disagree about what is selectable.
  const { methods: acceptedMethods } =
    await resolveBrandAcceptedPayoutMethods(brandId);
  const defaultMethod: "PAYPAL" | "WISE" | null = acceptedMethods[0] ?? null;

  if (!record) {
    return NextResponse.json({
      brandId,
      brandName,
      method: null,
      details: null,
      acceptedMethods,
      defaultMethod,
    });
  }

  return NextResponse.json({
    brandId,
    brandName,
    method: record.method as "PAYPAL" | "WISE",
    details: safeDecryptDetails(record.details),
    updatedAt: record.updatedAt.toISOString(),
    acceptedMethods,
    defaultMethod,
  });
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // S1: block an admin act-as from DELETING a creator's payout destination.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const { brandId } = await params;

  // Read the record FIRST so a deletion (a destination change to "none") is auditable.
  const existing = await prisma.creatorPayoutInfo.findUnique({
    where: { creatorId_brandId: { creatorId: userId!, brandId } },
    select: { method: true, details: true },
  });

  await prisma.creatorPayoutInfo.deleteMany({
    where: { creatorId: userId!, brandId },
  });

  // §6 invariant 2: a removed destination is an auditable change — record it with a null
  // newFingerprint and notify both parties. No prior record → nothing changed → silent.
  if (existing) {
    await recordPayoutInfoChange({
      creatorId: userId!,
      brandId,
      actorType: "CREATOR",
      realAdminId: null,
      method: existing.method,
      oldFingerprint: fingerprintDestination(
        existing.method,
        safeDecryptDetails(existing.details),
      ),
      newFingerprint: null,
    });
  }

  return NextResponse.json({ ok: true });
}
