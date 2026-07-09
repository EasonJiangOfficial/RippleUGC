/**
 * GET /api/ultra/va-invites/[token] — public invite details for the VA
 * landing page (/va-invite/[token]).
 *
 * Relocated from /api/va/invites/[token] (Inc 9) — the /api/va/* middleware
 * blanket 403'd the invited person before they held a VA seat. Lookup is by
 * SHA-256 digest of the URL token (raw tokens are never stored), and the
 * response is minimized: no creator email, only the display name the invite
 * email already showed.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { hashInviteToken } from "@/lib/va/invite-token";

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ token: string }> },
) {
  const { token } = await ctx.params;

  const invite = await prisma.vaInvite.findUnique({
    where: { tokenHash: hashInviteToken(token) },
    include: {
      creator: { select: { name: true, plan: true } },
    },
  });

  if (!invite) {
    return NextResponse.json({ error: "Invite not found" }, { status: 404 });
  }

  const expired = invite.expiresAt < new Date();
  const accepted = Boolean(invite.acceptedAt);
  const creatorStillUltra = invite.creator.plan === "ULTRA";

  return NextResponse.json({
    invite: {
      id: invite.id,
      vaEmail: invite.vaEmail,
      expiresAt: invite.expiresAt.toISOString(),
      acceptedAt: invite.acceptedAt?.toISOString() ?? null,
      expired,
      accepted,
      creatorStillUltra,
      creator: {
        name: invite.creator.name,
      },
    },
  });
}
