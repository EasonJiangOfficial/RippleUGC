/**
 * POST /api/org/members/[creatorId]/deals/join?orgKind=community
 *   Body (strict) { masterId, edits?, accountIds? }.
 *   201 { deal: { id, name, brandSponsored, updatedAt, ...DealEditableValues
 *   when not sponsored }, bindErrors }.
 *
 * A community coach joins an open UGC deal FOR a student ("Join a UGC deal" in
 * the Add a UGC deal popup): the student's own join commit, run for the
 * student. Rules: lib/org/member-deal-join.ts.
 *
 * Order, every refusal before any write:
 *  1. `requireOrgMemberGate`: 400 orgKind, 401 no session, 403 staff seat /
 *     wrong org kind / the student themself / not a member;
 *  2. `guardAdminImpersonation`: an admin "Log in as" session is 403;
 *  3. a brand gate is 403;
 *  4. 30 creates or joins per coach per hour (shared with the create), else 429;
 *  5. 400 bad body, or edits on a brand-sponsored deal ("The brand sets this
 *     UGC deal's terms."), or a bad pay structure; 404 a deal not on the
 *     student's open list ("This UGC deal is no longer open."); 409 already
 *     joined (a retry with other terms too), or a name the student uses;
 *  6. a picked account, before the join: 404 not the student's, 403 on a deal
 *     the coach can't change or tracking-only on a brand-sponsored deal (or
 *     held by the bind guard), 409 a second Facebook Page.
 * A retry of a committed join (same terms) binds the picked accounts. An
 * account that fails to bind after the join is in `bindErrors`; the join
 * stays. A join never counts toward the student's plan cap.
 *
 * No GET handler; under "View as" the middleware 403s this POST. Silent.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireOrgMemberGate } from "@/lib/org/post-detail";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { checkRateLimit } from "@/lib/rate-limit";
import { COACH_WRITE_RATE_LIMIT } from "@/lib/org/member-deal-edit";
import { accountRefusalResponse, joinMemberDeal, UGC_DEAL_NOT_OPEN } from "@/lib/org/member-deal-join";
import { COACH_DEAL_RATE_LIMITED } from "@/lib/org/coach-deal-copy";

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

  const result = await joinMemberDeal({ gate, creatorId, body: await req.json().catch(() => null) });
  switch (result.kind) {
    case "ok":
      return NextResponse.json({ deal: result.deal, bindErrors: result.bindErrors }, { status: 201 });
    case "invalid":
      return NextResponse.json({ error: result.error }, { status: 400 });
    case "not-found":
      return NextResponse.json({ error: UGC_DEAL_NOT_OPEN }, { status: 404 });
    case "already-joined":
    case "name-taken":
      return NextResponse.json({ error: result.message }, { status: 409 });
    case "refused":
      return NextResponse.json({ error: result.message }, { status: 403 });
    case "account-refused":
      return accountRefusalResponse(result.refusal);
  }
}
