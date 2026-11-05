/**
 * PATCH  /api/org/members/[creatorId]/accounts/[accountId]?orgKind=community
 *   Body (strict) { campaignId: string | null }. 200 { account }.
 *   Put one live account of the student on any of their active UGC deals
 *   (personal, joined or brand-sponsored; never a community's program row), or
 *   take it off (null). Any live account, login or tracking-only; a
 *   tracking-only account never goes on a brand-sponsored deal (403).
 *
 * DELETE /api/org/members/[creatorId]/accounts/[accountId]?orgKind=community
 *   200 { ok: true }. Remove a TRACKING-ONLY account (soft disconnect, history
 *   kept). A logged-in account is 403: only the student can disconnect it.
 *
 * Rules: lib/org/member-account-edit.ts. Gate order as every coach route:
 * requireOrgMemberGate -> guardAdminImpersonation -> community only (403).
 * 404 for an account that is not a live account of THIS student, or a deal
 * outside that set. 403 for an account on a deal a coach can't change. No GET handler; under "View as" the
 * middleware 403s both verbs. Silent.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireOrgMemberGate } from "@/lib/org/post-detail";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { adminControlledCampaignWriteResponse } from "@/lib/connected-account/campaign-bind-guard";
import { assignStudentAccount, removeStudentAccount } from "@/lib/org/member-account-edit";

type Ctx = { params: Promise<{ creatorId: string; accountId: string }> };

const ACCOUNT_NOT_FOUND = { error: "Account not found" };

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { creatorId, accountId } = await params;
  const gated = await requireOrgMemberGate(req, creatorId);
  if (gated.error) return gated.error;

  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const { gate } = gated;
  if (gate.orgKind !== "COMMUNITY") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const result = await assignStudentAccount({
    gate,
    creatorId,
    accountId,
    body: await req.json().catch(() => null),
  });
  switch (result.kind) {
    case "ok":
      return NextResponse.json({ account: result.account });
    case "invalid":
      return NextResponse.json({ error: result.error }, { status: 400 });
    case "account-not-found":
      return NextResponse.json(ACCOUNT_NOT_FOUND, { status: 404 });
    case "deal-not-found":
      return NextResponse.json({ error: "UGC deal not found" }, { status: 404 });
    case "locked":
      return NextResponse.json({ error: result.message }, { status: 403 });
    case "bind-refused":
      return adminControlledCampaignWriteResponse(result.refusal);
    case "conflict":
      return NextResponse.json({ error: result.message }, { status: 409 });
  }
}

export async function DELETE(req: NextRequest, { params }: Ctx) {
  const { creatorId, accountId } = await params;
  const gated = await requireOrgMemberGate(req, creatorId);
  if (gated.error) return gated.error;

  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const { gate } = gated;
  if (gate.orgKind !== "COMMUNITY") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const result = await removeStudentAccount({ gate, creatorId, accountId });
  switch (result.kind) {
    case "ok":
      return NextResponse.json({ ok: true });
    case "account-not-found":
      return NextResponse.json(ACCOUNT_NOT_FOUND, { status: 404 });
    case "login-account":
    case "locked":
    case "refused":
      return NextResponse.json({ error: result.message }, { status: 403 });
  }
}
