/**
 * POST /api/creator/referrals/withdraw — trigger a referral earnings withdrawal.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { isReferralProgramActive } from "@/lib/referral/settings";
import {
  ReferralWithdrawalError,
  requestReferralWithdrawal,
} from "@/lib/referral/withdraw";

function notFound() {
  return NextResponse.json({ error: "Not found" }, { status: 404 });
}

function mapWithdrawalError(err: ReferralWithdrawalError): NextResponse {
  switch (err.code) {
    case "PROGRAM_INACTIVE":
      return notFound();
    case "CONNECT_DISABLED":
      return NextResponse.json(
        { error: "Payouts are not available yet" },
        { status: 503 },
      );
    case "BELOW_MINIMUM":
    case "NO_BALANCE":
      return NextResponse.json({ error: err.message }, { status: 400 });
    case "CONNECT_NOT_READY":
      return NextResponse.json(
        { error: "Connect your payout account before withdrawing" },
        { status: 409 },
      );
    case "IN_PROGRESS":
      return NextResponse.json({ error: err.message }, { status: 409 });
    default:
      return NextResponse.json({ error: err.message }, { status: 400 });
  }
}

export async function POST(_req: NextRequest) {
  if (!(await isReferralProgramActive())) return notFound();

  const { userId, error } = await requireSession();
  if (error) return error;

  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { role: true },
  });
  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }
  if (user.role !== "CREATOR") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const result = await requestReferralWithdrawal(userId!);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof ReferralWithdrawalError) {
      return mapWithdrawalError(err);
    }
    console.error("[creator/referrals/withdraw]", err);
    return NextResponse.json(
      { error: "Withdrawal failed" },
      { status: 500 },
    );
  }
}
