/**
 * POST /api/org/resources/folders — create a folder
 */
import { NextRequest, NextResponse } from "next/server";
import { requireOrgLeader } from "@/lib/community/auth";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { createFolder, createFolderSchema } from "@/lib/org/resources";

async function postHandler(req: NextRequest) {
  const { orgId, error } = await requireOrgLeader();
  if (error) return error;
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

export const POST = withJsonErrorBoundary("org/resources/folders POST", postHandler);
