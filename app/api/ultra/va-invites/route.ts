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
import { checkRateLimit } from "@/lib/rate-limit";

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Abuse controls for outbound VA-invite email (VA-2). The POST both MINTS a row
 * and SENDS an email with no throttle otherwise — an email-spam vector even
 * though it is plan-gated to paying creators.
 */
/** Max unexpired, unaccepted invites one creator may have outstanding at once. */
const MAX_PENDING_INVITES = 5;
/** Sliding-window rate cap on the send action (mint OR re-send). */
const INVITE_RATE_MAX = 10;
const INVITE_RATE_WINDOW_SEC = 60 * 60;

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

  // (VA-2 c) Rate-limit the SEND action (a mint OR a re-send both dispatch email)
  // on a per-creator sliding window, reusing the shared Redis limiter (fails open
  // when Redis is unavailable — the pending cap below is the hard backstop).
  const rl = await checkRateLimit(`va-invite:${userId}`, {
    maxRequests: INVITE_RATE_MAX,
    windowSec: INVITE_RATE_WINDOW_SEC,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many invite emails — please wait a bit and try again." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } },
    );
  }

  const now = new Date();

  // (VA-2 b) Same-email dedupe: an outstanding pending invite for THIS address is
  // RE-SENT rather than duplicated. The raw token is unrecoverable (only its hash
  // is stored), so a working link needs a fresh token — we rotate it ON THE
  // EXISTING ROW (no new VaInvite) and refresh the expiry. A distinct messageKey
  // (the outbox dedupes on messageKey) guarantees the re-send actually goes out.
  const existingInvite = await prisma.vaInvite.findFirst({
    where: {
      creatorUserId: userId!,
      vaEmail,
      acceptedAt: null,
      expiresAt: { gt: now },
    },
    select: { id: true },
  });
  if (existingInvite) {
    const rawToken = generateInviteToken();
    const tokenHash = hashInviteToken(rawToken);
    const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);
    const invite = await prisma.vaInvite.update({
      where: { id: existingInvite.id },
      data: { token: tokenHash, tokenHash, expiresAt },
      select: { id: true, vaEmail: true, expiresAt: true },
    });
    const { subject, html } = buildVaInviteEmail({
      creatorName: creator.name,
      acceptUrl: vaInviteAcceptUrl(rawToken),
      expiresAt: invite.expiresAt,
    });
    await enqueueEmail({
      messageKey: `${vaInviteMessageKey(invite.id)}:resend:${tokenHash.slice(0, 12)}`,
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

  // (VA-2 a) Cap outstanding (unexpired, unaccepted) invites per creator. Only a
  // genuinely NEW email reaches here (a re-send returned above), so the cap can't
  // be tripped by re-sending an address that already counts toward it.
  const pendingCount = await prisma.vaInvite.count({
    where: { creatorUserId: userId!, acceptedAt: null, expiresAt: { gt: now } },
  });
  if (pendingCount >= MAX_PENDING_INVITES) {
    return NextResponse.json(
      {
        error: `You have ${MAX_PENDING_INVITES} pending VA invites — revoke one or wait for it to expire before sending another.`,
      },
      { status: 409 },
    );
  }

  // The raw token is emailed and immediately forgotten — only its SHA-256
  // digest is persisted (in both the legacy `token` column and `tokenHash`).
  const rawToken = generateInviteToken();
  const tokenHash = hashInviteToken(rawToken);
  const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);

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
