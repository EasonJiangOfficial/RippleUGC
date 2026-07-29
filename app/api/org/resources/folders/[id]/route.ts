/**
 * PATCH  /api/org/resources/folders/[id]
 * DELETE /api/org/resources/folders/[id]
 */
import { NextRequest, NextResponse } from "next/server";
import { requireOrgLeader } from "@/lib/community/auth";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import {
  deleteFolder,
  renameFolder,
  renameFolderSchema,
} from "@/lib/org/resources";

type Params = { params: Promise<{ id: string }> };

async function patchHandler(req: NextRequest, { params }: Params) {
  const { orgId, error } = await requireOrgLeader();
  if (error) return error;
  const { id } = await params;
  const body = await req.json().catch(() => null);
  const parsed = renameFolderSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }
  const result = await renameFolder(orgId!, id, parsed.data);
  if ("error" in result) {
    return NextResponse.json({ error: result.error }, { status: 404 });
  }
  return NextResponse.json({ folder: result.folder });
}

async function deleteHandler(_req: NextRequest, { params }: Params) {
  const { orgId, error } = await requireOrgLeader();
  if (error) return error;
  const { id } = await params;
  const result = await deleteFolder(orgId!, id);
  if ("error" in result) {
    return NextResponse.json({ error: result.error }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}

export const PATCH = withJsonErrorBoundary("org/resources/folders/[id] PATCH", patchHandler);
export const DELETE = withJsonErrorBoundary("org/resources/folders/[id] DELETE", deleteHandler);
