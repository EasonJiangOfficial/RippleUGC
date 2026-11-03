/**
 * PATCH /api/org/members/[creatorId]/deals/[campaignId]?orgKind=community
 *   Body (strict) { ...any DEAL_EDITABLE_FIELDS, expectedUpdatedAt }.
 *   200 { deal: { id, updatedAt, ...DealEditableValues } }.
 *
 * A community coach edits one of a student's UGC deals: every field the
 * student edits themself, pay included (owner override, 2026-11-03). Rules and
 * write path: lib/org/member-deal-edit.ts -> lib/campaigns/deal-write.ts.
 *
 * Order, every refusal before any write:
 *  1. `requireOrgMemberGate` (lib/org/post-detail.ts): 400 orgKind, 401 no
 *     session, 403 staff seat / wrong org kind / the creator / not a member;
 *  2. `guardAdminImpersonation`: an admin "Log in as" session is refused (403).
 *     This verb writes pay fields, so the guard stays IN this verb;
 *  3. a brand gate is 403: the brand twin stays read-only;
 *  4. a deal outside `coachEditableDealWhere` is 404 (brand-sponsored, a
 *     program row, archived, a master, another creator's id);
 *  5. the strict body: 400 on any other key or an out-of-range value;
 *  6. the compare-and-set write: 409 on a stale version or a taken name.
 *
 * No GET handler; under "View as" the middleware 403s this PATCH.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireOrgMemberGate } from "@/lib/org/post-detail";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import {
  applyMemberDealEdit,
  findCoachEditableDeal,
  parseMemberDealEdit,
} from "@/lib/org/member-deal-edit";

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ creatorId: string; campaignId: string }> },
) {
  const { creatorId, campaignId } = await params;
  const gated = await requireOrgMemberGate(req, creatorId);
  if (gated.error) return gated.error;

  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const { gate } = gated;
  if (gate.orgKind !== "COMMUNITY") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const deal = await findCoachEditableDeal(gate, creatorId, campaignId);
  if (!deal) {
    return NextResponse.json({ error: "UGC deal not found" }, { status: 404 });
  }

  const parsed = parseMemberDealEdit(await req.json().catch(() => null));
  if (parsed.error !== null) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  const result = await applyMemberDealEdit({ gate, creatorId, deal, input: parsed.input });
  if (result.kind === "conflict") {
    return NextResponse.json({ error: result.message }, { status: 409 });
  }
  if (result.kind === "invalid") {
    return NextResponse.json({ error: result.error }, { status: 400 });
  }
  return NextResponse.json({ deal: result.deal });
}
