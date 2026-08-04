/**
 * GET /api/brand/creators/[id]/payout-info — redacted payout info for a creator
 *
 * The brand only sees masked values; the full encrypted payload stays
 * server-side and is only decrypted by the payout execution endpoint.
 *
 * Auth: requireBrandManager, NOT requireBrandSession (C1). Even masked, this is
 * a creator's payout identity — a staff-only seat (EDITOR / HEAD_EDITOR / VA)
 * must never read it, and a membership-EXISTS check alone is not an authority
 * check.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandManager } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encrypt";

type PayoutDetails = {
  paypalEmail?: string;
  wiseEmail?: string;
  wisePaymentLink?: string;
};

function maskEmail(email: string): string {
  const [user, domain] = email.split("@");
  if (!user || !domain) return "***";
  const visibleLen = Math.min(2, Math.max(user.length - 1, 0));
  const visible = user.slice(0, visibleLen);
  const masked = "*".repeat(Math.max(1, user.length - visible.length));
  return `${visible}${masked}@${domain}`;
}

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

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const { brandId, error } = await requireBrandManager();
  if (error) return error;

  const { id: creatorId } = await params;

  // Must be a brand member of the caller's brand
  const membership = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId: brandId!, creatorId } },
    select: { id: true },
  });
  if (!membership) {
    return NextResponse.json(
      { error: "Creator is not a member of your brand" },
      { status: 403 }
    );
  }

  const record = await prisma.creatorPayoutInfo.findUnique({
    where: { creatorId_brandId: { creatorId, brandId: brandId! } },
  });

  if (!record) {
    return NextResponse.json({ method: null });
  }

  const details = safeDecryptDetails(record.details);

  if (record.method === "PAYPAL") {
    return NextResponse.json({
      method: "PAYPAL" as const,
      paypalEmailMasked: details.paypalEmail
        ? maskEmail(details.paypalEmail)
        : null,
    });
  }

  // WISE
  return NextResponse.json({
    method: "WISE" as const,
    wiseEmailMasked: details.wiseEmail ? maskEmail(details.wiseEmail) : null,
    hasPaymentLink: Boolean(details.wisePaymentLink),
  });
}
