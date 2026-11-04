/**
 * POST /api/org/members/[creatorId]/deals?orgKind=community
 *   Body (strict) { name, description?, color?, defaultHashtags?, dailyVideos?,
 *   ...every pay field the student edits (DEAL_EDITABLE_FIELDS), accountIds? }.
 *   201 { deal: { id, updatedAt, ...DealEditableValues }, bindErrors, payError? }.
 *
 * A community coach adds a personal UGC deal FOR a student, with its pay and
 * accounts, in one request ("Create your own" in the Add a UGC deal popup).
 * The student owns it and the student's plan cap applies. Rules:
 * lib/org/member-deal-join.ts and lib/org/member-deal-edit.ts.
 *
 * Order, every refusal before any write:
 *  1. `requireOrgMemberGate`: 400 orgKind, 401 no session, 403 staff seat /
 *     wrong org kind / the student themself / not a member;
 *  2. `guardAdminImpersonation`: an admin "Log in as" session is 403;
 *  3. a brand gate is 403: the brand twin stays read-only;
 *  4. 30 creates or joins per coach per hour, else 429;
 *  5. 400 bad body or pay; a picked account: 404 not the student's, 403 on a
 *     deal the coach can't change (or held by the bind guard), 409 a second
 *     Facebook Page;
 *  6. 409 name taken, 403 { code: "DEAL_CAP" } at the student's cap.
 * An account that fails to bind after the create is in `bindErrors`; the deal
 * stays.
 *
 * No GET handler; under "View as" the middleware 403s this POST. Silent.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireOrgMemberGate } from "@/lib/org/post-detail";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { checkRateLimit } from "@/lib/rate-limit";
import { adminControlledCampaignWriteResponse } from "@/lib/connected-account/campaign-bind-guard";
import { COACH_WRITE_RATE_LIMIT, DEAL_NAME_TAKEN_MESSAGE } from "@/lib/org/member-deal-edit";
import { createMemberDealWithAccounts } from "@/lib/org/member-deal-join";
import type { AccountRefusal } from "@/lib/org/member-account-edit";
import { COACH_DEAL_RATE_LIMITED, DEAL_CAP_CODE } from "@/lib/org/coach-deal-copy";

/** The coach assign route's statuses and sentences, for a picked account. */
function accountRefusalResponse(refusal: AccountRefusal): NextResponse {
  switch (refusal.kind) {
    case "account-not-found":
      return NextResponse.json({ error: "Account not found" }, { status: 404 });
    case "locked":
      return NextResponse.json({ error: refusal.message }, { status: 403 });
    case "bind-refused":
      return adminControlledCampaignWriteResponse(refusal.refusal);
    case "conflict":
      return NextResponse.json({ error: refusal.message }, { status: 409 });
  }
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ creatorId: string }> },
) {
  const { creatorId } = await params;
  const gated = await requireOrgMemberGate(req, creatorId);
  if (gated.error) return gated.error;

  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const { gate } = gated;
  if (gate.orgKind !== "COMMUNITY") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const limit = await checkRateLimit(`coach-deal-create:${gate.userId}`, COACH_WRITE_RATE_LIMIT);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: COACH_DEAL_RATE_LIMITED },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } },
    );
  }

  const result = await createMemberDealWithAccounts({
    gate,
    creatorId,
    body: await req.json().catch(() => null),
  });
  switch (result.kind) {
    case "ok":
      return NextResponse.json(
        {
          deal: result.deal,
          bindErrors: result.bindErrors,
          ...(result.payError ? { payError: result.payError } : {}),
        },
        { status: 201 },
      );
    case "invalid":
      return NextResponse.json({ error: result.error }, { status: 400 });
    case "account-refused":
      return accountRefusalResponse(result.refusal);
    case "name-taken":
      return NextResponse.json({ error: DEAL_NAME_TAKEN_MESSAGE }, { status: 409 });
    case "cap":
      return NextResponse.json({ error: result.message, code: DEAL_CAP_CODE }, { status: 403 });
    case "not-found":
      return NextResponse.json({ error: "Student not found" }, { status: 404 });
  }
}
