/**
 * POST /api/ultra/va-invites/[token]/accept — VA accepts a creator invite.
 *
 * Relocated from /api/va/invites/[token]/accept (Inc 9). Serializable
 * transaction: validate token/email/org/cap, create VaAssignment, and mark
 * the invite accepted exactly once. Two hardening changes vs the old route:
 *
 *  - Lookup is by SHA-256 digest of the URL token (raw tokens never stored).
 *  - Atomic org-attach precondition: if the creator has no brandId yet, the
 *    accept fails 409 BEFORE the VaAssignment is created or the invite is
 *    consumed — so the invite stays retryable once an admin assigns the org.
 *    (Previously the org attach was best-effort AFTER consumption, which
 *    could permanently lock the VA out of /va: requireVa needs the
 *    BrandTeamMember seat that only inviteTeamMember creates.)
 */
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { VA_MAX_CREATORS } from "@/lib/va/auth";
import { inviteTeamMember } from "@/lib/team/provision";
import { hashInviteToken } from "@/lib/va/invite-token";

class AcceptError extends Error {
  constructor(
    public readonly status: 400 | 403 | 404 | 409 | 410,
    message: string,
  ) {
    super(message);
  }
}

export async function POST(
  _req: NextRequest,
  ctx: { params: Promise<{ token: string }> },
) {
  const { userId, session, error } = await requireSession();
  if (error) return error;

  const { token } = await ctx.params;
  const sessionUser = session?.user as { role?: string; email?: string };
  if (sessionUser?.role === "BRAND") {
    return NextResponse.json(
      { error: "Brand accounts cannot accept VA invites" },
      { status: 403 },
    );
  }

  const userEmail = (sessionUser?.email ?? "").trim().toLowerCase();
  if (!userEmail) {
    return NextResponse.json({ error: "Email required" }, { status: 400 });
  }

  let creatorBrandId: string | null = null;
  let creatorUserId: string | null = null;
  let creatorName: string | null = null;

  try {
    await prisma.$transaction(
      async (tx) => {
        const invite = await tx.vaInvite.findUnique({
          where: { tokenHash: hashInviteToken(token) },
          include: {
            creator: { select: { id: true, plan: true, brandId: true, name: true } },
          },
        });
        if (!invite) throw new AcceptError(404, "Invite not found");
        if (invite.acceptedAt) throw new AcceptError(410, "Invite already accepted");
        if (invite.expiresAt < new Date()) throw new AcceptError(410, "Invite has expired");
        if (invite.creator.plan !== "ULTRA") {
          throw new AcceptError(410, "Creator is no longer on Ultra");
        }
        if (userEmail !== invite.vaEmail.toLowerCase()) {
          throw new AcceptError(
            403,
            "This invite was sent to a different email. Log in with the invited email to accept.",
          );
        }
        // Atomic org-attach precondition (409 BEFORE consuming the invite):
        // without a brand org there is no BrandTeamMember seat to provision,
        // and a consumed invite would strand the VA outside /va forever. The
        // invite stays pending and this accept can simply be retried later.
        if (!invite.creator.brandId) {
          throw new AcceptError(
            409,
            "This creator has no brand organization assigned yet. Ask the admin to assign one, then retry this invite link.",
          );
        }

        creatorBrandId = invite.creator.brandId;
        creatorUserId = invite.creatorUserId;
        creatorName = invite.creator.name;

        const existingForCreator = await tx.vaAssignment.findUnique({
          where: { creatorUserId: invite.creatorUserId },
          select: { vaUserId: true },
        });
        if (existingForCreator) {
          if (existingForCreator.vaUserId === userId) return;
          throw new AcceptError(409, "This creator already has a VA assigned");
        }

        const vaCount = await tx.vaAssignment.count({ where: { vaUserId: userId! } });
        if (vaCount >= VA_MAX_CREATORS) {
          throw new AcceptError(
            409,
            `A VA can manage at most ${VA_MAX_CREATORS} creators`,
          );
        }

        await tx.vaAssignment.create({
          data: { vaUserId: userId!, creatorUserId: invite.creatorUserId },
        });

        const claim = await tx.vaInvite.updateMany({
          where: { id: invite.id, acceptedAt: null },
          data: { acceptedAt: new Date() },
        });
        if (claim.count === 0) {
          throw new AcceptError(409, "Invite was already accepted");
        }
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (e) {
    if (e instanceof AcceptError) {
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    return NextResponse.json(
      { error: "That assignment changed, please try again" },
      { status: 409 },
    );
  }

  // Attach the VA to the creator's assigned brand org so /va auth works.
  // Kept OUTSIDE the tx (inviteTeamMember does its own writes) — but it is
  // only reachable with a non-null brandId thanks to the in-tx 409 above.
  if (creatorBrandId) {
    const org = await prisma.user.findUnique({
      where: { id: creatorBrandId },
      select: { brandName: true, name: true, orgType: true },
    });
    if (org) {
      await inviteTeamMember({
        orgId: creatorBrandId,
        orgName: org.brandName ?? org.name ?? "Ripple Ultra",
        orgKind: org.orgType === "COMMUNITY" ? "COMMUNITY" : "BRAND",
        inviterUserId: creatorUserId!,
        email: userEmail,
        role: "VA",
      });
    }
  }

  return NextResponse.json({
    success: true,
    redirectTo: "/va",
    creatorName,
  });
}
