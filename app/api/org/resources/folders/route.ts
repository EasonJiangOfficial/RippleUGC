/**
 * POST /api/org/resources/folders — create a folder
 */
import { NextRequest, NextResponse } from "next/server";
import { requireOrgLeader } from "@/lib/community/auth";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";
import { createFolder, createFolderSchema } from "@/lib/org/resources";
import { routeHandler } from "@/lib/api/json-boundary";
import { refuseStaffResourceWrite } from "@/app/api/org/resources/write-guard";

async function postHandler(req: NextRequest) {
  const { orgId, userId, teamRole, error } =
    await requireOrgLeader({ allowStaff: true });
  if (error) return error;
  const staffDenied = refuseStaffResourceWrite(teamRole);
  if (staffDenied) return staffDenied;
  const disabled = await refuseHiddenNavFeature(orgId!, userId!, "resources");
  if (disabled) return disabled;
  const body = await req.json().catch(() => null);
  const parsed = createFolderSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }
  const result = await createFolder(orgId!, parsed.data);
  if ("error" in result) {
    return NextResponse.json({ error: result.error }, { status: 404 });
  }
  return NextResponse.json({ folder: result.folder }, { status: 201 });
}

export const POST = routeHandler("org/resources/folders POST", postHandler);
