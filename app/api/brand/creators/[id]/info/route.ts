/**
 * BRAND leader — per-member PERSONAL INFO (phone, weekly meeting, portfolio).
 *  - GET   /api/brand/creators/[id]/info → stored info + member email +
 *          a suggested portfolio URL auto-resolved from their Ripple portfolio
 *  - PATCH /api/brand/creators/[id]/info → leader updates the fields
 *
 * THIN lens wrapper: this file owns ONLY the brand auth guard
 * (`requireBrandSession`). Validation + the org-scoped read/write live in
 * lib/org/member-ops-http.ts, shared verbatim with the community sibling, so
 * the two leader surfaces cannot drift (they did: this route started life as a
 * near-verbatim fork).
 *
 * IDOR-safe: requireBrandSession resolves the acting brand SERVER-SIDE (never
 * a request value) and the shared handler verifies [id] is a current member of
 * THAT org before reading/writing (404 otherwise — no existence leak).
 */
import { NextRequest } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import {
  handleGetMemberInfo,
  handlePatchMemberInfo,
} from "@/lib/org/member-ops-http";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;
  const { id } = await params;
  return handleGetMemberInfo({ orgKind: "brand", orgId: brandId!, memberId: id });
}

async function patchHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;
  const { id } = await params;
  return handlePatchMemberInfo(req, {
    orgKind: "brand",
    orgId: brandId!,
    memberId: id,
  });
}

export const PATCH = withJsonErrorBoundary("brand/creators/[id]/info PATCH", patchHandler);
