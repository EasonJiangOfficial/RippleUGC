/**
 * PATCH  /api/org/resources/[id]
 * DELETE /api/org/resources/[id]
 */
import { NextRequest, NextResponse } from "next/server";
import { requireOrgLeader } from "@/lib/community/auth";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import {
  deleteResource,
  updateResource,
  updateResourceSchema,
} from "@/lib/org/resources";

type Params = { params: Promise<{ id: string }> };

async function patchHandler(req: NextRequest, { params }: Params) {
  const { orgId, error } = await requireOrgLeader();
  if (error) return error;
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

async function deleteHandler(_req: NextRequest, { params }: Params) {
  const { orgId, error } = await requireOrgLeader();
  if (error) return error;
  const { id } = await params;
  const result = await deleteResource(orgId!, id);
  if ("error" in result) {
    return NextResponse.json({ error: result.error }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}

export const PATCH = withJsonErrorBoundary("org/resources/[id] PATCH", patchHandler);
export const DELETE = withJsonErrorBoundary("org/resources/[id] DELETE", deleteHandler);
