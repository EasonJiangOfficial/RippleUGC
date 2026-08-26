/**
 * Community LEADERSHIP team (staff) routes — the community-flavored mirror of
 * `/api/brand/team`. Distinct from `/api/community/invites`, which invites
 * CREATORS into the community roster.
 *
 * GET  /api/community/team — list the community owner + every leader
 *                            (BrandTeamMember rows on the community org).
 * POST /api/community/team — invite a leader by email (owner only).
 *
 * Invite behavior matches the brand staff flow (lib/team/provision.ts): an
 * email with no account gets an auto-provisioned coaching account with an
 * emailed random password; an existing account just gains the membership
 * alongside whatever it already is. Email failures surface as `warning`
 * without rolling anything back. The response NEVER contains a password.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireCommunityLeader } from "@/lib/community/auth";
import { listTeam, resolveViewerMembershipRole } from "@/lib/team/manage";
import { requireTeamInviteManager } from "@/lib/team/invite-link-http";
import {
  inviteTeamMember,
  type InviteTeamMemberResult,
} from "@/lib/team/provision";
import { CROSS_ORG_STAFF_ERROR } from "@/lib/team/seat-conflict";
import { refuseHiddenStaffNav } from "@/lib/org/staff-nav-access";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";

/**
 * GET /api/community/team — list the leadership team. Any leader (owner or
 * manager) may view; `viewerRole` lets the UI gate its management controls.
 */
export async function GET() {
  const { userId, communityId, teamRole, error } = await requireCommunityLeader();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(communityId!, userId!, "team");
  if (disabled) return disabled;
  const hidden = await refuseHiddenStaffNav(communityId!, userId!, "team");
  if (hidden) return hidden;

  const [team, viewerMembershipRole] = await Promise.all([
    listTeam(communityId!),
    resolveViewerMembershipRole(communityId!, userId!),
  ]);
  return NextResponse.json({ team, communityId, viewerRole: teamRole, viewerMembershipRole });
}

const inviteSchema = z.object({
  // Canonicalise at the boundary — mirrors /api/brand/team and register.
  email: z.string().trim().toLowerCase().email(),
  name: z.string().trim().min(1).max(100).optional(),
  role: z.enum(["MANAGER", "VA", "EDITOR", "HEAD_EDITOR"]).optional().default("MANAGER"),
});

/** Map a provisioning result to the route's HTTP response. */
function inviteResponse(result: InviteTeamMemberResult): NextResponse {
  switch (result.status) {
    case "invalid":
      return NextResponse.json(
        {
          error:
            result.reason === "self"
              ? "You cannot invite yourself"
              : "The community owner is already on the team",
        },
        { status: 400 },
      );
    case "already-member":
      return NextResponse.json(
        { error: "This user is already on the team" },
        { status: 409 },
      );
    case "conflict":
      return NextResponse.json(
        { error: "This invite raced another change, please try again" },
        { status: 409 },
      );
    case "cross-org-staff":
      return NextResponse.json(
        { error: CROSS_ORG_STAFF_ERROR },
        { status: 409 },
      );
    case "added": {
      // UNIFORM payload (Codex MEDIUM) — same rule as the brand route: never
      // reveal whether the email already had an account (no `accountCreated`,
      // no per-kind warning), or org owners gain a registered-email oracle.
      const warning = result.emailDelivered
        ? undefined
        : "They were added, but the email could not be delivered. If they can't sign in, ask them to use the Forgot password page with this email address.";
      return NextResponse.json({
        ...result.member,
        emailDelivered: result.emailDelivered,
        ...(warning ? { warning } : {}),
      });
    }
  }
}

/**
 * POST /api/community/team — invite a leadership-team member (owner only).
 * Auto-provisions a coaching account for emails with no existing user.
 */
export async function POST(req: NextRequest) {
  // OWNER or MANAGER may invite staff — but NOT a VA/EDITOR. The session
  // `teamRole` collapses VA/EDITOR to "MANAGER" (lib/brand-auth.ts), so
  // requireCommunityLeader alone would admit a VA/EDITOR; the raw-role
  // requireTeamInviteManager re-check closes that. The role a manager can grant
  // is further bounded by the invite zod enum below (MANAGER|VA|EDITOR — never
  // OWNER). Role change + removal stay owner-only (their own routes).
  const { userId, communityId, communityName, error } =
    await requireCommunityLeader();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(communityId!, userId!, "team");
  if (disabled) return disabled;

  const denied = await requireTeamInviteManager(communityId!, userId!);
  if (denied) return denied;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = inviteSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  const result = await inviteTeamMember({
    orgId: communityId!,
    orgName: communityName ?? "Your community",
    orgKind: "COMMUNITY",
    inviterUserId: userId!,
    email: parsed.data.email,
    name: parsed.data.name,
    role: parsed.data.role,
  });

  return inviteResponse(result);
}
