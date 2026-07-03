/**
 * GET /api/warmup-qa — the leader's warmup QA queue for their org.
 *
 * AUTHZ: org-leader ONLY (requireOrgLeader → OWNER/MANAGER of a brand/community
 * org). Deliberately NOT under /api/va (that namespace is middleware-confined to
 * VA sessions, and a leader is not a VA). A creator/VA has no org-leader session
 * → 401/403. ORG-SCOPED: every row is for a creator who is a member of the
 * acting leader's org (enforced in lib/va/warmup-qa.ts — no cross-org leakage).
 * Also returns the org's warmup entitlement summary so the UI can gate the
 * review surface behind the paid add-on. MONEY-FREE.
 */
import { NextResponse } from "next/server";
import { requireOrgLeader } from "@/lib/community/auth";
import { listWarmupQaTasks } from "@/lib/va/warmup-qa";
import { getWarmupEntitlementSummary } from "@/lib/warmup/entitlement";

export async function GET() {
  const { orgId, error } = await requireOrgLeader();
  if (error) return error;

  const [entitlement, tasks] = await Promise.all([
    getWarmupEntitlementSummary(orgId),
    listWarmupQaTasks(orgId),
  ]);

  return NextResponse.json({ entitlement, tasks });
}
