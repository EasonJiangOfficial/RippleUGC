import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import { closePayCycle } from "@/lib/pay-cycle-service";
import { toNum } from "@/lib/money";
import { blockIfCommunityOrg } from "@/lib/community";

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Codex D5: closing a cycle with Connect ON prepares + enqueues a REAL brand ACH
  // debit (pay-cycle-service). An admin acting-as a brand must never initiate that —
  // block act-as, same as creator onboarding / billing / referral-withdraw.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  // COMMUNITY orgs are metrics-only — no pay-cycle closing.
  const communityBlocked = await blockIfCommunityOrg(userId!);
  if (communityBlocked) return communityBlocked;

  const { id } = await params;

  const payCycle = await prisma.payCycle.findUnique({
    where: { id },
    select: { brandId: true, status: true },
  });

  if (!payCycle) {
    return NextResponse.json({ error: "Pay cycle not found" }, { status: 404 });
  }

  if (payCycle.brandId !== userId!) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }

  if (payCycle.status !== "OPEN") {
    return NextResponse.json({ error: "Pay cycle is not open" }, { status: 400 });
  }

  try {
    const closed = await closePayCycle(id);
    // Serialize Decimal money columns to plain numbers (audit P1-8).
    return NextResponse.json({
      ...closed,
      totalAmount: toNum(closed.totalAmount),
      entries: closed.entries.map((e) => ({
        ...e,
        basePay: toNum(e.basePay),
        bonusPay: toNum(e.bonusPay),
        totalPay: toNum(e.totalPay),
      })),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to close pay cycle";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
