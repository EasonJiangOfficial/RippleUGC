/**
 * GET    /api/creator/brand-payout-info/[brandId] — return the creator's own payout info for a brand
 * DELETE /api/creator/brand-payout-info/[brandId] — delete the record
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encrypt";

type PayoutDetails = {
  paypalEmail?: string;
  wiseEmail?: string;
  wisePaymentLink?: string;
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

  const { brandId } = await params;

  const record = await prisma.creatorPayoutInfo.findUnique({
    where: { creatorId_brandId: { creatorId: userId!, brandId } },
  });

  const brand = await prisma.user.findUnique({
    where: { id: brandId },
    select: { brandName: true, name: true },
  });
  const brandName = brand?.brandName ?? brand?.name ?? "Brand";

  // Determine which payout methods the brand has connected via Payment Integrations.
  // Creators should only be able to save info for methods the brand has an active
  // payout provider for — otherwise the brand can't actually send them money.
  const integrations = await prisma.paymentIntegration.findMany({
    where: { brandId, status: "CONNECTED", provider: { in: ["PAYPAL", "WISE"] } },
    select: { provider: true },
  });
  const acceptedMethods = Array.from(
    new Set(integrations.map((i) => i.provider as "PAYPAL" | "WISE")),
  );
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

  const { brandId } = await params;

  await prisma.creatorPayoutInfo.deleteMany({
    where: { creatorId: userId!, brandId },
  });

  return NextResponse.json({ ok: true });
}
