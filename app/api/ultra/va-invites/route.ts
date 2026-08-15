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
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import {
  EFFECTIVE_PLAN_SELECT,
  isProTierFeatureEligible,
  type EffectivePlanUser,
} from "@/lib/plan";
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

/** Thrown inside the cap tx when the creator is already at MAX_PENDING_INVITES. */
class PendingCapError extends Error {}

/**
 * Retryable write-contention: P2002 (unique race) or P2034 (Serializable write
 * conflict). Duck-typed on `code` so it holds across Prisma client instances and
 * unit-test mocks alike (mirrors the accept route's isRetryablePrismaError).
 */
function isRetryableContention(err: unknown): boolean {
  if (typeof err !== "object" || err === null || !("code" in err)) return false;
  const code = (err as { code?: unknown }).code;
  return code === "P2002" || code === "P2034";
}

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
  // ENTITLEMENT (spec Q17: "I just want to implement it in Pro and Max"). This
  // is an ADMISSION surface — accepting the invite CREATES the VaAssignment —
  // so it cannot key on membership without being circular. Resolved, never the
  // raw column: a lapsed MAX trial still stores MAX.
  //
  // isProTierFeatureEligible, NOT a raw isProTierPlan(effectivePlan(...)) check
  // (2026-08-15 fix): effectivePlan resolves an ACTIVE trial to MAX, so the raw
  // check waved every free-trial user through to a REAL human VA — see that
  // predicate's docblock (lib/plan-entitlement.ts) for the full incident.
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { name: true, email: true, ...EFFECTIVE_PLAN_SELECT },
  });
  if (!user || !isProTierFeatureEligible(user as EffectivePlanUser)) {
    return NextResponse.json(
      { error: "A Pro or Max plan is required to invite a VA" },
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
  // on a per-creator sliding window. FAIL-CLOSED: when Redis is unavailable the
  // limiter DENIES rather than admits. The re-send path (below) rotates an
  // existing row and never inserts, so it bypasses the pending cap entirely — a
  // fail-open limiter would leave unlimited token-rotating re-sends as an
  // email-spam vector with NO backstop. Denying on limiter outage closes that.
  const rl = await checkRateLimit(`va-invite:${userId}`, {
    maxRequests: INVITE_RATE_MAX,
    windowSec: INVITE_RATE_WINDOW_SEC,
    failClosed: true,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many invite emails. Please wait a bit and try again." },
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
    const { subject, html } = buildVaInviteEmail({
      creatorName: creator.name,
      acceptUrl: vaInviteAcceptUrl(rawToken),
      expiresAt,
    });
    // (G3) Rotate the token AND queue the re-send email ATOMICALLY. The raw
    // token is unrecoverable (only its hash is stored), so rotating invalidates
    // the recipient's original link; if the outbox insert then failed, the user
    // would be stranded with a dead link and NO replacement email. Threading the
    // tx into enqueueEmail makes the EmailOutbox insert part of the SAME
    // transaction as the rotation — an enqueue failure rolls the rotation back,
    // leaving the original link valid. A second re-send re-rotates + re-enqueues.
    const invite = await prisma.$transaction(async (tx) => {
      const rotated = await tx.vaInvite.update({
        where: { id: existingInvite.id },
        data: { token: tokenHash, tokenHash, expiresAt },
        select: { id: true, vaEmail: true, expiresAt: true },
      });
      await enqueueEmail(
        {
          messageKey: `${vaInviteMessageKey(rotated.id)}:resend:${tokenHash.slice(0, 12)}`,
          to: vaEmail,
          subject,
          html,
        },
        tx,
      );
      return rotated;
    });
    return NextResponse.json({
      invite: {
        id: invite.id,
        vaEmail: invite.vaEmail,
        expiresAt: invite.expiresAt,
      },
    });
  }

  // The raw token is emailed and immediately forgotten — only its SHA-256
  // digest is persisted (in both the legacy `token` column and `tokenHash`).
  const rawToken = generateInviteToken();
  const tokenHash = hashInviteToken(rawToken);
  const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);

  // (VA-2 a) SERIALIZABLE pending cap. The count and the insert MUST NOT race: a
  // plain count-then-create lets N concurrent sends each observe 4 pending and all
  // insert, blowing past the cap. Running both inside ONE Serializable tx makes
  // the read+write atomic under Postgres SSI — a losing concurrent send aborts
  // with a 40001 serialization failure (Prisma P2034), surfaced below as a
  // retryable 409 rather than an admitted over-cap row (and no email goes out for
  // the aborted attempt, since the enqueue happens only after the tx commits).
  // Only a genuinely NEW email reaches here (a re-send returned above), so the cap
  // can't be tripped by re-sending an address that already counts toward it.
  let invite: { id: string; vaEmail: string; expiresAt: Date };
  try {
    invite = await prisma.$transaction(
      async (tx) => {
        const pendingCount = await tx.vaInvite.count({
          where: {
            creatorUserId: userId!,
            acceptedAt: null,
            expiresAt: { gt: now },
          },
        });
        if (pendingCount >= MAX_PENDING_INVITES) {
          throw new PendingCapError();
        }
        return tx.vaInvite.create({
          data: {
            token: tokenHash,
            tokenHash,
            vaEmail,
            creatorUserId: userId!,
            expiresAt,
          },
          select: { id: true, vaEmail: true, expiresAt: true },
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (err) {
    if (err instanceof PendingCapError) {
      return NextResponse.json(
        {
          error: `You have ${MAX_PENDING_INVITES} pending VA invites. Revoke one or wait for it to expire before sending another.`,
        },
        { status: 409 },
      );
    }
    // A concurrent send won the cap race (serialization / unique conflict).
    // Nothing was committed and no email was sent — tell the caller to retry.
    if (isRetryableContention(err)) {
      return NextResponse.json(
        { error: "Another invite is being sent right now. Please retry in a moment." },
        { status: 409 },
      );
    }
    throw err;
  }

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
