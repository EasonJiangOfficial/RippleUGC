/**
 * Brand shareable staff-invite LINK routes (owner OR manager) — the
 * brand-flavored sibling of `/api/community/team/invite-link`. Both delegate to
 * the shared handlers in lib/team/invite-link-http.ts; they differ only in how
 * they authorize. The org id is resolved SERVER-SIDE (requireBrandSession) —
 * never from the client.
 *
 * Access is gated on the acting user's RAW BrandTeamMember.role via
 * requireTeamInviteManager (true OWNER or MANAGER only) because the session
 * `teamRole` collapses VA/EDITOR to "MANAGER" — a VA/EDITOR must NOT reach these
 * mutations. Role CHANGE + member REMOVAL stay owner-only (their own routes).
 *
 * GET    — list the org's active links.
 * POST   — create/rotate the link for a role (EDITOR|VA|MANAGER).
 * DELETE — revoke a link by id.
 */
import { NextRequest } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import {
  handleListInviteLinks,
  handleCreateInviteLink,
  handleRevokeInviteLink,
  requireTeamInviteManager,
} from "@/lib/team/invite-link-http";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";
import { routeHandler } from "@/lib/api/json-boundary";

export async function GET() {
  const { userId, brandId, error } = await requireBrandSession();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(brandId!, userId!, "team");
  if (disabled) return disabled;
  const denied = await requireTeamInviteManager(brandId!, userId!);
  if (denied) return denied;
  return handleListInviteLinks(brandId!);
}

async function postHandler(req: NextRequest) {
  const { userId, brandId, error } = await requireBrandSession();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(brandId!, userId!, "team");
  if (disabled) return disabled;
  const denied = await requireTeamInviteManager(brandId!, userId!);
  if (denied) return denied;
  return handleCreateInviteLink(req, brandId!, userId!);
}

async function deleteHandler(req: NextRequest) {
  const { userId, brandId, error } = await requireBrandSession();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(brandId!, userId!, "team");
  if (disabled) return disabled;
  const denied = await requireTeamInviteManager(brandId!, userId!);
  if (denied) return denied;
  return handleRevokeInviteLink(req, brandId!);
}

export const POST = routeHandler("brand/team/invite-link POST", postHandler);
export const DELETE = routeHandler("brand/team/invite-link DELETE", deleteHandler);
