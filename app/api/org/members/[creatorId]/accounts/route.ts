/**
 * POST /api/org/members/[creatorId]/accounts?orgKind=community
 *   Body (strict) { platform, handle, campaignId?: string | null }.
 *   201 { account: { id, platform, username, kind: "TRACKING", campaignId }, warning? }.
 *
 * A community coach adds a student's Instagram, TikTok or YouTube account by
 * USERNAME. Tracking only: Ripple reads its public posts and views and never
 * posts to it. Rules: lib/org/member-account-edit.ts.
 *
 * Order, every refusal before any write:
 *  1. `requireOrgMemberGate`: 400 orgKind, 401, 403 (staff seat, wrong org
 *     kind, the student themself, not a member);
 *  2. `guardAdminImpersonation`: an admin "Log in as" session is 403;
 *  3. a brand gate is 403;
 *  4. 30 adds per coach per hour, else 429;
 *  5. 400 bad body or username (Facebook and Snapchat refused) or a
 *     brand-sponsored `campaignId` (tracking only never goes on one), 404 a
 *     `campaignId` that is not one of THIS student's active UGC deals, 404 a
 *     student who left the roster mid-request (re-read in the write's tx),
 *     409 { code: "ALREADY_CONNECTED" | "HELD_BY_OTHER_USER" }.
 * `warning` (advisory, after commit): nothing public was found for the name.
 *
 * No GET handler; under "View as" the middleware 403s this POST. Silent.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireOrgMemberGate } from "@/lib/org/post-detail";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { checkRateLimit } from "@/lib/rate-limit";
import { COACH_WRITE_RATE_LIMIT } from "@/lib/org/member-deal-edit";
import { addStudentAccountByHandle } from "@/lib/org/member-account-edit";
import { COACH_ACCOUNT_RATE_LIMITED } from "@/lib/org/coach-deal-copy";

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

  const limit = await checkRateLimit(`coach-account-add:${gate.userId}`, COACH_WRITE_RATE_LIMIT);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: COACH_ACCOUNT_RATE_LIMITED },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } },
    );
  }

  const result = await addStudentAccountByHandle({
    gate,
    creatorId,
    body: await req.json().catch(() => null),
  });
  switch (result.kind) {
    case "ok":
      return NextResponse.json(
        result.warning ? { account: result.account, warning: result.warning } : { account: result.account },
        { status: 201 },
      );
    case "invalid":
      return NextResponse.json({ error: result.error }, { status: 400 });
    case "deal-not-found":
      return NextResponse.json({ error: "UGC deal not found" }, { status: 404 });
    case "not-on-roster":
      return NextResponse.json({ error: "Creator is not a member of your community" }, { status: 404 });
    case "already-connected":
      return NextResponse.json({ error: result.message, code: "ALREADY_CONNECTED" }, { status: 409 });
    case "held-by-other-user":
      return NextResponse.json({ error: result.message, code: "HELD_BY_OTHER_USER" }, { status: 409 });
    case "conflict":
      return NextResponse.json({ error: result.message }, { status: 409 });
  }
}
