import { NextRequest, NextResponse } from "next/server";
import { routeHandler } from "@/lib/api/json-boundary";
import { requireCreatorWithPlan } from "@/lib/editor/creator-session";
import { getCreatorEditRequest, listPostableCampaigns } from "@/lib/editor/creator-requests";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { IMPERSONATION_COOKIE } from "@/lib/community/cookie";
import { PREVIEW_ROLE_COOKIE } from "@/lib/org/preview-role-cookie";
import { STUDENT_VIEW_COOKIE } from "@/lib/community/student-view-cookie";

async function getHandler(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { userId, error } = await requireCreatorWithPlan();
  if (error) return error;
  const { id } = await ctx.params;
  const request = await getCreatorEditRequest(userId!, id);
  // Same response for missing and another creator's request; do not expose existence.
  if (!request) return NextResponse.json({ error: "Editor request not found." }, { status: 404 });
  const readOnly = [IMPERSONATION_COOKIE, PREVIEW_ROLE_COOKIE, STUDENT_VIEW_COOKIE]
    .some((name) => req.cookies.has(name)) || Boolean(await guardAdminImpersonation());
  return NextResponse.json({ request, campaigns: await listPostableCampaigns(userId!), canMutate: !readOnly },
    { headers: { "Cache-Control": "private, no-store" } });
}
export const GET = routeHandler("editing/requests/[id]/detail GET", getHandler);
