/**
 * POST /api/editor/orgs/[orgId]/apply — an editor applies to join an org.
 *
 * EDITOR-ONLY (requireEditor()). Writes ONLY an EditorOrgApplication row
 * (a request) — never a BrandTeamMember seat. Membership is granted solely by
 * the org-side accept in lib/editor/org-applications.ts `decideOrgApplication`,
 * gated by `requireTeamInviteManager` (app/api/org/editor-applications/[id]/route.ts).
 * An editor therefore cannot self-grant membership through this route: there
 * is no code path here that writes BrandTeamMember at all.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireEditor } from "@/lib/editor/auth";
import {
  applyToOrg,
  isOrgApplicationHttpError,
} from "@/lib/editor/org-applications";
import { routeHandler } from "@/lib/api/json-boundary";

const applySchema = z.object({
  message: z.string().trim().max(500).optional(),
});

type Ctx = { params: Promise<{ orgId: string }> };

async function handlePost(req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  const guard = await requireEditor();
  if (guard.error) return guard.error;

  const { orgId } = await ctx.params;
  // The body is entirely optional (a bare `{}` — or no body at all — is a
  // valid "apply with no message"), so a malformed/empty body degrades to
  // `{}` here rather than 400ing via parseJsonBody's stricter contract.
  const body = await req.json().catch(() => ({}));
  const parsed = applySchema.safeParse(body ?? {});
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  }

  try {
    const application = await applyToOrg({
      editorUserId: guard.userId,
      brandId: orgId,
      note: parsed.data.message?.length ? parsed.data.message : null,
    });
    return NextResponse.json({ application }, { status: 201 });
  } catch (err) {
    if (isOrgApplicationHttpError(err)) {
      return NextResponse.json({ error: err.code }, { status: err.status });
    }
    throw err;
  }
}

export const POST = routeHandler("editor/orgs/[orgId]/apply POST", handlePost);
