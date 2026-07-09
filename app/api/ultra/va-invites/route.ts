/**
 * POST   /api/ultra/va-invites — ULTRA creator invites a VA by email.
 * GET    /api/ultra/va-invites — list this creator's pending VA invites.
 * DELETE /api/ultra/va-invites — revoke one of this creator's PENDING invites.
 *
 * Relocated from /api/va/invites (Inc 9): the /api/va/* middleware blanket
 * 403s every non-VA caller, which made the creator-facing invite flow dead on
 * arrival. /api/ultra/* has no middleware blanket and must never be
 * plan-gated at middleware level — the in-route ULTRA check below is a role
 * gate on the CREATOR, enforced here.
 *
 * Token hardening: the DB stores only the SHA-256 digest of the invite token
 * (token AND tokenHash columns both carry the digest); the raw token exists
 * solely in the invite email.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { enqueueEmail } from "@/lib/email/outbox";
import {
  buildVaInviteEmail,
  vaInviteMessageKey,
  vaInviteAcceptUrl,
} from "@/lib/email/va-invite";
import { generateInviteToken, hashInviteToken } from "@/lib/va/invite-token";

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const inviteSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
});

const revokeSchema = z.object({
  inviteId: z.string().min(1),
});

async function requireUltraCreator(userId: string, role: string | undefined) {
  if (role === "BRAND") {
    return NextResponse.json(
      { error: "Brand accounts cannot invite VAs from this flow" },
      { status: 403 },
    );
  }
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { plan: true, name: true, email: true },
  });
  if (!user || user.plan !== "ULTRA") {
    return NextResponse.json(
      { error: "Ultra plan required to invite a VA" },
      { status: 403 },
    );
  }
  return user;
}

export async function GET() {
  const { userId, session, error } = await requireSession();
  if (error) return error;
  const role = (session?.user as { role?: string })?.role;
  const gate = await requireUltraCreator(userId!, role);
  if (gate instanceof NextResponse) return gate;

  const invites = await prisma.vaInvite.findMany({
    where: {
      creatorUserId: userId!,
      acceptedAt: null,
      expiresAt: { gt: new Date() },
    },
    select: {
      id: true,
      vaEmail: true,
      expiresAt: true,
      createdAt: true,
    },
    orderBy: { createdAt: "desc" },
  });

  const assignment = await prisma.vaAssignment.findUnique({
    where: { creatorUserId: userId! },
    select: {
      va: { select: { name: true, email: true, image: true } },
    },
  });

  return NextResponse.json({
    invites,
    assignedVa: assignment
      ? {
          name: assignment.va.name,
          email: assignment.va.email,
          image: assignment.va.image,
        }
      : null,
  });
}

export async function POST(req: NextRequest) {
  const { userId, session, error } = await requireSession();
  if (error) return error;
  const role = (session?.user as { role?: string })?.role;
  const creator = await requireUltraCreator(userId!, role);
  if (creator instanceof NextResponse) return creator;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = inviteSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid email" }, { status: 400 });
  }
  const vaEmail = parsed.data.email;

  if (vaEmail === creator.email?.toLowerCase()) {
    return NextResponse.json(
      { error: "You cannot invite yourself" },
      { status: 400 },
    );
  }

  const existingAssignment = await prisma.vaAssignment.findUnique({
    where: { creatorUserId: userId! },
    select: { id: true },
  });
  if (existingAssignment) {
    return NextResponse.json(
      { error: "You already have a VA assigned" },
      { status: 409 },
    );
  }

  // The raw token is emailed and immediately forgotten — only its SHA-256
  // digest is persisted (in both the legacy `token` column and `tokenHash`).
  const rawToken = generateInviteToken();
  const tokenHash = hashInviteToken(rawToken);
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS);

  const invite = await prisma.vaInvite.create({
    data: {
      token: tokenHash,
      tokenHash,
      vaEmail,
      creatorUserId: userId!,
      expiresAt,
    },
    select: { id: true, vaEmail: true, expiresAt: true },
  });

  const { subject, html } = buildVaInviteEmail({
    creatorName: creator.name,
    acceptUrl: vaInviteAcceptUrl(rawToken),
    expiresAt: invite.expiresAt,
  });
  await enqueueEmail({
    messageKey: vaInviteMessageKey(invite.id),
    to: vaEmail,
    subject,
    html,
  });

  return NextResponse.json({
    invite: {
      id: invite.id,
      vaEmail: invite.vaEmail,
      expiresAt: invite.expiresAt,
    },
  });
}

export async function DELETE(req: NextRequest) {
  const { userId, session, error } = await requireSession();
  if (error) return error;
  const role = (session?.user as { role?: string })?.role;
  const gate = await requireUltraCreator(userId!, role);
  if (gate instanceof NextResponse) return gate;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = revokeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid invite id" }, { status: 400 });
  }

  // Scoped delete: only the inviting creator, only while still pending —
  // an accepted invite is an audit record and must survive.
  const deleted = await prisma.vaInvite.deleteMany({
    where: {
      id: parsed.data.inviteId,
      creatorUserId: userId!,
      acceptedAt: null,
    },
  });
  if (deleted.count === 0) {
    return NextResponse.json(
      { error: "Invite not found or already accepted" },
      { status: 404 },
    );
  }

  return NextResponse.json({ success: true });
}
