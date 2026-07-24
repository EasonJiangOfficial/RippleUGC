/**
 * Escrow epic (U3 round 2, M13/M20/L3) — POST /api/brand/pay-cycles/[id]/cancel
 *
 * Completes the HELD lifecycle's "give up waiting on funding" branch: cancels
 * a HELD pay cycle (releasing any reservation and moving it to CANCELLED)
 * instead of leaving the brand stuck retrying `closePayCycle` forever with no
 * intention to top up. Only a HELD cycle is cancellable via this route — see
 * `cancelHeldPayCycle`'s doc comment (lib/pay-cycle-service.ts) for why OPEN
 * is out of scope here and CLOSED/PAID/CANCELLED are terminal.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import { cancelHeldPayCycle, PayCycleNotHeldError } from "@/lib/pay-cycle-service";
import { blockIfCommunityOrg } from "@/lib/community";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Mirrors the close route's guards: cancelling a HELD cycle is a money-
  // adjacent action (it releases an escrow hold) an admin act-as must never
  // trigger, and COMMUNITY orgs never run pay cycles at all.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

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
  if (payCycle.status !== "HELD") {
    return NextResponse.json(
      { error: "Only a HELD pay cycle can be cancelled" },
      { status: 400 },
    );
  }

  try {
    const cancelled = await cancelHeldPayCycle(id);
    return NextResponse.json({ cancelled: true, status: cancelled.status });
  } catch (err) {
    if (err instanceof PayCycleNotHeldError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    const message = err instanceof Error ? err.message : "Failed to cancel pay cycle";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
