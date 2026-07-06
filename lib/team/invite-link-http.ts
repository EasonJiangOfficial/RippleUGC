/**
 * Shared request handling for the shareable staff-invite-link routes so the
 * brand (`/api/brand/team/invite-link`) and community
 * (`/api/community/team/invite-link`) route files stay thin siblings that
 * differ ONLY in how they authorize (requireBrandOwner vs
 * requireCommunityLeader). The org id is always resolved SERVER-SIDE by the
 * caller and passed in — a client can never supply it.
 *
 * Owner-only is enforced by the CALLER (both entry points gate on the OWNER
 * seat before delegating here). The role is restricted to EDITOR|VA|MANAGER
 * via a zod enum, so an invitee can never be granted a wider role than the
 * link the owner chose.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import {
  createOrRotateTeamInvite,
  listTeamInvites,
  revokeTeamInvite,
} from "@/lib/team/invite-link";

/**
 * Raw-role authorization for the team INVITE + invite-LINK mutations.
 *
 * The session `teamRole` COLLAPSES every non-owner membership (MANAGER, VA,
 * EDITOR) down to "MANAGER" (lib/brand-auth.ts `requireOrgSession`), so the
 * relaxed "owner OR manager may invite" gate would otherwise ALSO admit a VA or
 * EDITOR who hits the API directly (they can't see the team-page UI, but the
 * route is reachable). This re-reads the acting user's TRUE
 * `BrandTeamMember.role` for THIS org and admits ONLY a real OWNER or MANAGER.
 *
 * The org ACCOUNT itself (`actingUserId === orgId`) is the BRAND-role owner and
 * has NO BrandTeamMember row → always allowed. Any other caller must hold an
 * OWNER or MANAGER membership on THIS org; a VA/EDITOR (or non-member) → denied.
 * Scoped by `brandId === orgId` so a membership on a DIFFERENT org never counts.
 */
export async function canManageTeamInvites(
  orgId: string,
  actingUserId: string,
): Promise<boolean> {
  if (actingUserId === orgId) return true;
  const member = await prisma.brandTeamMember.findFirst({
    where: { brandId: orgId, userId: actingUserId },
    select: { role: true },
  });
  return member?.role === "OWNER" || member?.role === "MANAGER";
}

/**
 * HTTP guard wrapping {@link canManageTeamInvites}: returns a 403 NextResponse
 * when the acting user is not a true OWNER/MANAGER on the org, else null. Shared
 * verbatim by the brand + community invite and invite-link routes so the
 * privilege check is IDENTICAL across both surfaces.
 */
export async function requireTeamInviteManager(
  orgId: string,
  actingUserId: string,
): Promise<NextResponse | null> {
  if (await canManageTeamInvites(orgId, actingUserId)) return null;
  return NextResponse.json(
    { error: "Only an owner or manager can manage team invites" },
    { status: 403 },
  );
}

/** POST body — create/rotate a link. `role` is the only required field. */
const createSchema = z.object({
  role: z.enum(["EDITOR", "HEAD_EDITOR", "VA", "MANAGER"]),
  /** ISO datetime; omitted/null = never expires. */
  expiresAt: z.string().datetime().nullish(),
  /** >=1; omitted/null = unlimited uses. */
  maxUses: z.number().int().positive().max(100000).nullish(),
});

/** DELETE body — revoke a link by id. */
const revokeSchema = z.object({
  id: z.string().min(1),
});

/** GET — list the org's active links. */
export async function handleListInviteLinks(
  orgId: string,
): Promise<NextResponse> {
  const links = await listTeamInvites(orgId);
  return NextResponse.json({ links });
}

/** POST — create/rotate the link for a role (revokes the prior active one). */
export async function handleCreateInviteLink(
  req: NextRequest,
  orgId: string,
  createdBy: string,
): Promise<NextResponse> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  const expiresAt = parsed.data.expiresAt
    ? new Date(parsed.data.expiresAt)
    : null;

  const link = await createOrRotateTeamInvite({
    orgId,
    role: parsed.data.role,
    createdBy,
    expiresAt,
    maxUses: parsed.data.maxUses ?? null,
  });

  return NextResponse.json({ link });
}

/** DELETE — revoke a link (org-scoped; a foreign id is a no-op 404). */
export async function handleRevokeInviteLink(
  req: NextRequest,
  orgId: string,
): Promise<NextResponse> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = revokeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  const revoked = await revokeTeamInvite(orgId, parsed.data.id);
  if (!revoked) {
    return NextResponse.json({ error: "Link not found" }, { status: 404 });
  }
  return NextResponse.json({ success: true });
}
