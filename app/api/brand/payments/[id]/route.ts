/**
 * PATCH /api/brand/payments/[id] — update a payment's status (approve / mark sent / confirm / fail)
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";
import { blockIfCommunityOrg } from "@/lib/community";

const PAYMENT_STATUSES = [
  "PENDING",
  "APPROVED",
  "SENT",
  "CONFIRMED",
  "FAILED",
] as const;

const patchSchema = z.object({
  status: z.enum(PAYMENT_STATUSES),
  referenceId: z.string().max(200).optional(),
});

async function requireBrand(userId: string): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true },
  });
  return user?.role === "BRAND";
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  if (!(await requireBrand(userId!))) {
    return NextResponse.json(
      { error: "Access denied. Brand account required." },
      { status: 403 },
    );
  }

  // COMMUNITY orgs are metrics-only — no payment status mutations.
  const communityBlocked = await blockIfCommunityOrg(userId!);
  if (communityBlocked) return communityBlocked;

  const { id } = await params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  const existing = await prisma.payment.findUnique({
    where: { id },
    select: { brandId: true, status: true },
  });

  if (!existing || existing.brandId !== userId!) {
    return NextResponse.json(
      { error: "Payment not found" },
      { status: 404 },
    );
  }

  const { status, referenceId } = parsed.data;

  const data: Record<string, unknown> = { status };
  if (referenceId !== undefined) data.referenceId = referenceId;
  if (status === "APPROVED" && !("approvedAt" in data)) {
    data.approvedAt = new Date();
  }
  if (status === "SENT") {
    data.sentAt = new Date();
  }
  if (status === "CONFIRMED") {
    data.confirmedAt = new Date();
  }

  const updated = await prisma.payment.update({
    where: { id },
    data,
    include: {
      creator: { select: { id: true, name: true, email: true } },
      campaign: { select: { id: true, name: true } },
    },
  });

  // Serialize the Decimal `amount` to a plain number (audit P1-8).
  return NextResponse.json({ ...updated, amount: toNum(updated.amount) });
}
