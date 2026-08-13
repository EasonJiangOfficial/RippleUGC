/**
 * POST /api/org/editor-applications/[id] — accept or decline an editor's
 * join application. Body: `{ decision: "accept" | "decline" }`.
 *
 * Gated by `requireOrgSession()` + `requireTeamInviteManager` — the SAME seam
 * that authorizes the org-initiated invite-link routes
 * (app/api/{brand,community}/team/invite-link/route.ts). An editor can never
 * hit this successfully as themselves: they hold no OWNER/MANAGER
 * BrandTeamMember row on the target org (or they wouldn't need to apply), so
 * `canManageTeamInvites` refuses them.
 *
 * `decideOrgApplication` performs the actual grant — see
 * lib/editor/org-applications.ts for the atomic PENDING-guarded transition
 * and the cross-org confined-seat check before the BrandTeamMember write.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireOrgSession } from "@/lib/brand-auth";
import { requireTeamInviteManager } from "@/lib/team/invite-link-http";
import {
  decideOrgApplication,
  isOrgApplicationHttpError,
} from "@/lib/editor/org-applications";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

const decisionSchema = z.object({
  decision: z.enum(["accept", "decline"]),
});

type Ctx = { params: Promise<{ id: string }> };

async function handlePost(req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  const session = await requireOrgSession();
  if (session.error) return session.error;

  const managerCheck = await requireTeamInviteManager(session.brandId, session.userId);
  if (managerCheck) return managerCheck;

  const { id } = await ctx.params;
  const body = await req.json().catch(() => null);
  const parsed = decisionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  }

  try {
    const result = await decideOrgApplication(
      session.brandId,
      session.userId,
      id,
      parsed.data.decision,
    );
    return NextResponse.json(result);
  } catch (err) {
    if (isOrgApplicationHttpError(err)) {
      return NextResponse.json({ error: err.code }, { status: err.status });
    }
    throw err;
  }
}

export const POST = withJsonErrorBoundary("org/editor-applications/[id] POST", handlePost);
