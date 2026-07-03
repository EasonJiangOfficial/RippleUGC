/**
 * GET /api/warmup-qa — the leader's warmup QA queue for their org.
 *
 * AUTHZ: org OWNER/MANAGER ONLY (requireOrgManager → the acting user's TRUE
 * BrandTeamMember.role, so a VA/EDITOR collapsed to teamRole "MANAGER" is 403'd).
 * Deliberately NOT under /api/va (that namespace is middleware-confined to
 * VA sessions, and a leader is not a VA). A creator/VA has no org-leader session
 * → 401/403. ORG-SCOPED: every row is for a creator who is a member of the
 * acting leader's org (enforced in lib/va/warmup-qa.ts — no cross-org leakage).
 * Also returns the org's warmup entitlement summary so the UI can gate the
 * review surface behind the paid add-on. MONEY-FREE.
 */
import { NextResponse } from "next/server";
import { requireOrgManager } from "@/lib/community/auth";
import { listWarmupQaTasks } from "@/lib/va/warmup-qa";
import { getWarmupEntitlementSummary } from "@/lib/warmup/entitlement";

export async function GET() {
  // Raw-role gate — a VA/EDITOR (collapsed to MANAGER in the session) must not
  // read the org's QA queue or entitlement. requireOrgManager re-checks the
  // true BrandTeamMember.role.
  const { orgId, error } = await requireOrgManager();
  if (error) return error;

  const [entitlement, tasks] = await Promise.all([
    getWarmupEntitlementSummary(orgId),
    listWarmupQaTasks(orgId),
  ]);

  return NextResponse.json({ entitlement, tasks });
}
