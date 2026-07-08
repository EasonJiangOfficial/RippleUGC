/**
 * GET /api/va/approvals — the VA brand-approval queue (Ultra Inc 4, plan §3
 * Phase 1). Lists brand-sponsored posts at PENDING_APPROVAL for the creators
 * assigned to the acting VA.
 *
 * Authorization: session-gated by the /api/va/* middleware blanket; per-creator
 * IDOR scoping is enforced by requireVa (creatorIds) → getVaApprovalQueue. An
 * empty scope returns { posts: [] }. MONEY-FREE (see lib/va/approval-queue.ts).
 */
import { NextResponse } from "next/server";
import { requireVa } from "@/lib/va/auth";
import { getVaApprovalQueue } from "@/lib/va/approval-queue";

export async function GET(): Promise<NextResponse> {
  const { creatorIds, error } = await requireVa();
  if (error) return error;

  const posts = await getVaApprovalQueue(creatorIds);
  return NextResponse.json({ posts });
}
