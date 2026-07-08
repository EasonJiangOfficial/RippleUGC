/**
 * GET /api/va/today — the acting VA's per-post warmup RUNSHEET for today
 * (ultra-workflow-v2.md §3 Phase 2). Assignment-scoped via requireVa (IDOR):
 * a VA only ever sees warmup tasks for creators assigned to them, for the local
 * day of their shift timezone.
 *
 * MONEY-FREE: getVaRunsheet projects platform + @handle (warmup needs the
 * account) but no token / pay / follower / Stripe field. Mutations live in
 * ../warmup-task/[id]/{claim,complete}.
 */
import { NextResponse } from "next/server";
import { requireVa } from "@/lib/va/auth";
import { getVaRunsheet } from "@/lib/va/runsheet";

export async function GET() {
  const { vaUserId, creatorIds, error } = await requireVa();
  if (error) return error;

  const runsheet = await getVaRunsheet(vaUserId, creatorIds);
  return NextResponse.json(runsheet);
}
