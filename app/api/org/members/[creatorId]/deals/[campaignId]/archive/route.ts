/**
 * POST   /api/org/members/[creatorId]/deals/[campaignId]/archive?orgKind=community — archive.
 * DELETE /api/org/members/[creatorId]/deals/[campaignId]/archive?orgKind=community — restore.
 *   200 { ok: true }.
 *
 * A community coach archives or restores one of a student's coach-editable UGC
 * deals (lib/org/member-deal-edit.ts). No hard delete. Archiving keeps every
 * post, view and payment. A restore obeys the STUDENT's plan cap, as their own
 * restore does: 403 { code: "DEAL_CAP" } with a sentence about the student.
 *
 * Gate order as the deal PATCH: requireOrgMemberGate -> guardAdminImpersonation
 * -> community only (403) -> 404 outside the editable / archived set.
 * No GET handler; under "View as" the middleware 403s both verbs. Silent.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireOrgMemberGate } from "@/lib/org/post-detail";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { archiveMemberDeal, restoreMemberDeal } from "@/lib/org/member-deal-edit";
import { DEAL_CAP_CODE } from "@/lib/org/coach-deal-copy";

type Ctx = { params: Promise<{ creatorId: string; campaignId: string }> };

export async function POST(req: NextRequest, { params }: Ctx) {
  const { creatorId, campaignId } = await params;
  const gated = await requireOrgMemberGate(req, creatorId);
  if (gated.error) return gated.error;

  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const { gate } = gated;
  if (gate.orgKind !== "COMMUNITY") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const result = await archiveMemberDeal({ gate, creatorId, campaignId });
  if (result.kind === "not-found") {
    return NextResponse.json({ error: "UGC deal not found" }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest, { params }: Ctx) {
  const { creatorId, campaignId } = await params;
  const gated = await requireOrgMemberGate(req, creatorId);
  if (gated.error) return gated.error;

  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const { gate } = gated;
  if (gate.orgKind !== "COMMUNITY") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const result = await restoreMemberDeal({ gate, creatorId, campaignId });
  switch (result.kind) {
    case "ok":
      return NextResponse.json({ ok: true });
    case "not-found":
      return NextResponse.json({ error: "Archived UGC deal not found" }, { status: 404 });
    case "cap":
      return NextResponse.json({ error: result.message, code: DEAL_CAP_CODE }, { status: 403 });
    case "refused":
      return NextResponse.json({ error: result.message }, { status: 409 });
  }
}
