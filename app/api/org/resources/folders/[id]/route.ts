/**
 * PATCH  /api/org/resources/folders/[id] — rename, reorder, or MOVE
 * DELETE /api/org/resources/folders/[id]?confirm=1
 *
 * PATCH accepts `parentId` now. It used to be stripped by zod, so a move
 * returned 200 while the folder never budged.
 *
 * DELETE is two-phase for the same reason as the resource route, but counted
 * across the WHOLE subtree: deleting a top-level folder cascades through every
 * nested folder and resource beneath it.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireOrgLeader } from "@/lib/community/auth";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";
import { routeHandler } from "@/lib/api/json-boundary";
import { refuseStaffResourceWrite } from "@/app/api/org/resources/write-guard";
import {
  deleteFolder,
  renameFolder,
  updateFolderSchema,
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
  const parsed = updateFolderSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }
  const result = await renameFolder(orgId!, id, parsed.data);
  if ("error" in result) {
    // "Folder not found" is a 404; a rejected move (into itself or into its own
    // subtree) is a client error about the requested shape -> 400.
    const message = result.error ?? "Folder not found";
    const status = message.includes("not found") ? 404 : 400;
    return NextResponse.json({ error: message }, { status });
  }
  return NextResponse.json({ folder: result.folder });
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

  const result = await deleteFolder(orgId!, id, { confirmDetach });
  if ("error" in result) {
    return NextResponse.json({ error: result.error }, { status: 404 });
  }
  if ("blocked" in result) {
    return NextResponse.json(
      {
        error: "This folder holds resources attached to published content",
        attached: result.blocked,
      },
      { status: 409 },
    );
  }
  return NextResponse.json({
    ok: true,
    deletedResourceCount: result.deletedResourceCount,
    detached: result.attachments,
  });
}

export const PATCH = routeHandler("org/resources/folders/[id] PATCH", patchHandler);
export const DELETE = routeHandler("org/resources/folders/[id] DELETE", deleteHandler);
