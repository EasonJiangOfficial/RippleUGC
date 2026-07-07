/**
 * GET /api/va/invites/[token] — public invite details for the VA landing page.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ token: string }> },
) {
  const { token } = await ctx.params;

  const invite = await prisma.vaInvite.findUnique({
    where: { token },
    include: {
      creator: { select: { name: true, email: true, plan: true } },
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
        email: invite.creator.email,
      },
    },
  });
}
