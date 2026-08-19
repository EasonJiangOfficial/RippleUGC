/**
 * Brand TEAM (staff) routes — multi-user brand accounts. Distinct from the
 * creator-roster invites (`/api/brand/invites`).
 *
 * GET  /api/brand/team — list the owner + every BrandTeamMember.
 * POST /api/brand/team — invite a team member by email (owner only).
 *
 * Invite behavior (coaching accounts): when the email has no RippleUGC
 * account, one is AUTO-PROVISIONED with a random password that is emailed to
 * them (see lib/team/provision.ts). When the email already has an account
 * (e.g. a creator), only the membership is added — password/plan untouched —
 * and a light notification email is sent. Email delivery failures never roll
 * back the membership but surface as a `warning` in the response. The
 * response NEVER contains a password.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireBrandSession } from "@/lib/brand-auth";
import { listTeam, resolveViewerMembershipRole } from "@/lib/team/manage";
import { requireTeamInviteManager } from "@/lib/team/invite-link-http";
import {
  inviteTeamMember,
  type InviteTeamMemberResult,
} from "@/lib/team/provision";
import { CROSS_ORG_STAFF_ERROR } from "@/lib/team/seat-conflict";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { refuseHiddenStaffNav } from "@/lib/org/staff-nav-access";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";

/**
 * GET /api/brand/team — list team members for the brand. Any team member
 * (owner or manager) may view the roster. `viewerRole` is the CALLER's
 * server-resolved role — the page gates its invite/role-change/remove
 * controls on it (Bugbot: gating on `session.role === "BRAND"` hid the
 * controls from a delegated OWNER team member, who the mutation routes'
 * `requireBrandOwner` legitimately allows). Mirrors /api/community/team.
 */
export async function GET() {
  const { userId, brandId, teamRole, error } = await requireBrandSession();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(brandId!, userId!, "team");
  if (disabled) return disabled;
  const hidden = await refuseHiddenStaffNav(brandId!, userId!, "team");
  if (hidden) return hidden;

  const [team, viewerMembershipRole] = await Promise.all([
    listTeam(brandId!),
    resolveViewerMembershipRole(brandId!, userId!),
  ]);
  return NextResponse.json({ team, brandId, viewerRole: teamRole, viewerMembershipRole });
}

const inviteSchema = z.object({
  // Canonicalise at the boundary (trim + lowercase BEFORE `.email()`) so the
  // unique-email lookup/create always uses the canonical form — mirrors
  // app/api/auth/register/route.ts and the suppression/login lookups.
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
              : "The brand owner is already on the team",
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
      // Surface email failures WITHOUT rolling back: a provisioned account is
      // recoverable via forgot-password, so tell the inviter what to relay.
      //
      // UNIFORM payload (Codex MEDIUM): the response must NOT distinguish a
      // newly-provisioned account from an existing one (no `accountCreated`,
      // no per-kind warning text) — that hands any org owner a
      // registered-email oracle for arbitrary addresses. Both paths send an
      // email, so one generic message covers both truthfully;
      // account-created/email-kind details stay server-side.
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
 * POST /api/brand/team — invite a team member (owner only). Auto-provisions
 * a coaching account for emails with no existing user.
 */
export async function POST(req: NextRequest) {
  // OWNER or MANAGER may invite staff — but NOT a VA/EDITOR. The session
  // `teamRole` collapses VA/EDITOR to "MANAGER" (lib/brand-auth.ts), so the
  // widened requireBrandSession gate alone would let a VA/EDITOR invite; the
  // raw-role requireTeamInviteManager re-check closes that. The role a manager
  // can grant is further bounded by the invite zod enum below (MANAGER|VA|EDITOR
  // — never OWNER). Role change + removal stay owner-only (their own routes).
  const { userId, brandId, error } = await requireBrandSession();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(brandId!, userId!, "team");
  if (disabled) return disabled;

  const denied = await requireTeamInviteManager(brandId!, userId!);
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

  // Resolve org naming for the email copy. COMMUNITY orgs reaching this route
  // get community wording — orgType is authoritative in the DB, not the token.
  const org = await prisma.user.findUnique({
    where: { id: brandId! },
    select: { brandName: true, name: true, orgType: true },
  });
  if (!org) {
    return NextResponse.json({ error: "Brand not found" }, { status: 404 });
  }

  const result = await inviteTeamMember({
    orgId: brandId!,
    orgName: org.brandName ?? org.name ?? "Your team",
    orgKind: org.orgType === COMMUNITY_ORG_TYPE ? "COMMUNITY" : "BRAND",
    inviterUserId: userId!,
    email: parsed.data.email,
    name: parsed.data.name,
    role: parsed.data.role,
  });

  return inviteResponse(result);
}
