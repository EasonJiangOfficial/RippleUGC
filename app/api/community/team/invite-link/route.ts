/**
 * Community shareable staff-invite LINK routes (owner OR manager) — the
 * community-flavored sibling of `/api/brand/team/invite-link`. Both delegate
 * to the shared handlers in lib/team/invite-link-http.ts; they differ only in
 * how they authorize. The org id is resolved SERVER-SIDE
 * (requireCommunityLeader) — never from the client.
 *
 * Access is gated on the acting user's RAW BrandTeamMember.role via
 * requireTeamInviteManager (true OWNER or MANAGER only). The session `teamRole`
 * collapses VA/EDITOR to "MANAGER", so a raw-role re-read is required to keep a
 * VA/EDITOR out of these mutations.
 *
 * GET    — list the org's active links.
 * POST   — create/rotate the link for a role (EDITOR|VA|MANAGER).
 * DELETE — revoke a link by id.
 */
import { NextRequest } from "next/server";
import { requireCommunityLeader } from "@/lib/community/auth";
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
  const { userId, communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(communityId!, userId!, "team");
  if (disabled) return disabled;
  const denied = await requireTeamInviteManager(communityId!, userId!);
  if (denied) return denied;
  return handleListInviteLinks(communityId!);
}

async function postHandler(req: NextRequest) {
  const { userId, communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(communityId!, userId!, "team");
  if (disabled) return disabled;
  const denied = await requireTeamInviteManager(communityId!, userId!);
  if (denied) return denied;
  return handleCreateInviteLink(req, communityId!, userId!);
}

export const POST = routeHandler("community/team/invite-link POST", postHandler);

async function deleteHandler(req: NextRequest) {
  const { userId, communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(communityId!, userId!, "team");
  if (disabled) return disabled;
  const denied = await requireTeamInviteManager(communityId!, userId!);
  if (denied) return denied;
  return handleRevokeInviteLink(req, communityId!);
}

export const DELETE = routeHandler("community/team/invite-link DELETE", deleteHandler);
