/**
 * GET /api/editor/orgs — browse orgs open to editor applications.
 *
 * EDITOR-ONLY (requireEditor(): an existing approved BrandTeamMember
 * EDITOR/HEAD_EDITOR seat, real org or the platform pool — see
 * lib/editor/auth.ts). This is the browse half of lib/editor/org-applications.ts;
 * applying is POST /api/editor/orgs/[orgId]/apply.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireEditor } from "@/lib/editor/auth";
import { listOpenOrgsForEditor } from "@/lib/editor/org-applications";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

async function handleGet(req: NextRequest): Promise<NextResponse> {
  const guard = await requireEditor();
  if (guard.error) return guard.error;

  const url = new URL(req.url);
  const pageRaw = Number(url.searchParams.get("page"));
  const limitRaw = Number(url.searchParams.get("limit"));

  const { orgs, hasMore } = await listOpenOrgsForEditor(guard.userId, {
    page: Number.isFinite(pageRaw) && pageRaw > 0 ? pageRaw : undefined,
    limit: Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : undefined,
  });

  return NextResponse.json({ orgs, hasMore });
}

export const GET = withJsonErrorBoundary("editor/orgs GET", handleGet);
