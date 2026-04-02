/**
 * GET /api/user/plan — returns current user's plan status and trial usage.
 * Also syncs plan from Stripe if the DB is out of date (e.g. missed webhook).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { getPlanStatus, syncPlanFromStripe } from "@/lib/plan";

export async function GET(_req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Attempt to sync from Stripe if DB plan looks stale
  await syncPlanFromStripe(userId!);

  const status = await getPlanStatus(userId!);
  if (!status) return NextResponse.json({ error: "User not found" }, { status: 404 });

  return NextResponse.json(status);
}
