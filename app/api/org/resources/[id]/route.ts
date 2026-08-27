/**
 * PATCH  /api/org/resources/[id]
 * DELETE /api/org/resources/[id]?confirm=1
 *
 * DELETE is two-phase when the resource feeds live content: without `confirm=1`
 * it answers 409 with the real `LessonOrgResource` / `RoadmapStepOrgResource`
 * counts and destroys nothing, so the UI can name the blast radius before the
 * leader commits. The cascade is unrecoverable (rows AND S3 bytes), so an
 * uninformed click must not be able to trigger it.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireOrgLeader } from "@/lib/community/auth";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";
import { routeHandler } from "@/lib/api/json-boundary";
import { refuseStaffResourceWrite } from "@/app/api/org/resources/write-guard";
import {
  deleteResource,
  updateResource,
  updateResourceSchema,
} from "@/lib/org/resources";

type Params = { params: Promise<{ id: string }> };

async function patchHandler(req: NextRequest, { params }: Params) {
  const { orgId, userId, teamRole, error } =
    await requireOrgLeader({ allowStaff: true });
  if (error) return error;
  const staffDenied = refuseStaffResourceWrite(teamRole);
  if (staffDenied) return staffDenied;
  const disabled = await refuseHiddenNavFeature(orgId!, userId!, "resources");
  if (disabled) return disabled;
  const { id } = await params;
  const body = await req.json().catch(() => null);
  const parsed = updateResourceSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }
  const result = await updateResource(orgId!, id, parsed.data);
  if ("error" in result) {
    const message = result.error ?? "Resource not found";
    const status = message.includes("not found") ? 404 : 400;
    return NextResponse.json({ error: message }, { status });
  }
  return NextResponse.json({ resource: result.resource });
}

async function deleteHandler(req: NextRequest, { params }: Params) {
  const { orgId, userId, teamRole, error } =
    await requireOrgLeader({ allowStaff: true });
  if (error) return error;
  const staffDenied = refuseStaffResourceWrite(teamRole);
  if (staffDenied) return staffDenied;
  const disabled = await refuseHiddenNavFeature(orgId!, userId!, "resources");
  if (disabled) return disabled;
  const { id } = await params;
  const confirmDetach = req.nextUrl.searchParams.get("confirm") === "1";

  const result = await deleteResource(orgId!, id, { confirmDetach });
  if ("error" in result) {
    return NextResponse.json({ error: result.error }, { status: 404 });
  }
  if ("blocked" in result) {
    return NextResponse.json(
      {
        error: "This resource is attached to published content",
        attached: result.blocked,
      },
      { status: 409 },
    );
  }
  return NextResponse.json({ ok: true, detached: result.attachments });
}

export const PATCH = routeHandler("org/resources/[id] PATCH", patchHandler);
export const DELETE = routeHandler("org/resources/[id] DELETE", deleteHandler);
