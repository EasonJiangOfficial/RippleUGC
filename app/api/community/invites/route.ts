/**
 * POST /api/community/invites — send a magic-link invite to a creator,
 * adding them to the community (a BrandMembership with brandId = communityId)
 * once they accept.
 * GET  /api/community/invites — list invites for the community.
 *
 * Mirrors `app/api/brand/invites/route.ts` but guards with
 * `requireCommunityLeader()` and uses the resolved `communityId` (the brand
 * org's user id) as the `brandId` on the invite / resulting membership. The
 * accept flow (`/invites/[token]`) already creates the BrandMembership, so no
 * new accept logic is needed. See docs/plans/community-routing.md (LANE team).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { toNumOrNull } from "@/lib/money";
import { requireCommunityLeader } from "@/lib/community/auth";
import { sendBrandInviteEmail } from "@/lib/brand-invite-email";
import { createNotification } from "@/lib/notification-service";
import { getOrCreateBrandCampaign } from "@/lib/brand-campaign";
import { createSignedDownloadUrl } from "@/lib/storage";

const INVITE_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

const postSchema = z.object({
  email: z.string().email(),
});

function generateToken(): string {
  return crypto.randomBytes(24).toString("base64url");
}

export async function POST(req: NextRequest) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Please enter a valid email address" },
      { status: 400 },
    );
  }

  const email = parsed.data.email.toLowerCase().trim();

  // Get or create the community's single UGC-program Campaign
  const campaign = await getOrCreateBrandCampaign(communityId);

  // Check existing user with this email
  const existingUser = await prisma.user.findUnique({
    where: { email },
    select: { id: true, role: true },
  });

  if (existingUser?.role === "BRAND") {
    return NextResponse.json(
      { error: "You can't invite a brand account as a creator" },
      { status: 400 },
    );
  }

  if (existingUser) {
    const existingMembership = await prisma.brandMembership.findUnique({
      where: {
        brandId_creatorId: { brandId: communityId, creatorId: existingUser.id },
      },
      select: { id: true },
    });
    if (existingMembership) {
      return NextResponse.json(
        { error: "This creator is already in your community" },
        { status: 409 },
      );
    }
  }

  // Check-then-create for a pending invite. Two concurrent callers could both
  // pass the check and create duplicate rows. We wrap both steps in a
  // Serializable transaction so the DB rejects (with a serialization error)
  // any concurrent second writer; we then surface it as a 409.
  //
  // Tradeoff: Serializable is slightly slower than the default READ COMMITTED,
  // but this is a low-frequency write path (a leader manually clicking
  // "Invite") so correctness wins.
  const cutoff = new Date(Date.now() - INVITE_EXPIRY_MS);
  const token = generateToken();
  const expiresAt = new Date(Date.now() + INVITE_EXPIRY_MS);

  // Sentinel class so callers can distinguish "already pending" (409) from
  // unexpected failures (500).
  class PendingInviteExistsError extends Error {}

  let invite: { id: string; email: string; status: string; expiresAt: Date; createdAt: Date };
  try {
    invite = await prisma.$transaction(
      async (tx) => {
        const pending = await tx.brandInvite.findFirst({
          where: {
            brandId: communityId,
            email,
            status: "PENDING",
            createdAt: { gte: cutoff },
          },
          select: { id: true, expiresAt: true },
        });

        if (pending && pending.expiresAt > new Date()) {
          throw new PendingInviteExistsError();
        }

        return tx.brandInvite.create({
          data: {
            campaignId: campaign.id,
            brandId: communityId,
            email,
            token,
            status: "PENDING",
            expiresAt,
          },
        });
      },
      { isolationLevel: "Serializable" },
    );
  } catch (err) {
    if (err instanceof PendingInviteExistsError) {
      return NextResponse.json(
        { error: "An invite has already been sent to this email" },
        { status: 409 },
      );
    }
    // Serializable conflicts surface as Postgres error 40001 ("could not
    // serialize access due to concurrent update"). Prisma wraps these — treat
    // ANY tx failure after the check as a duplicate-invite conflict: the
    // alternative (500) would leak a crash on a legitimate race.
    const msg = err instanceof Error ? err.message : "";
    if (/could not serialize|40001|unique constraint/i.test(msg)) {
      return NextResponse.json(
        { error: "An invite has already been sent to this email" },
        { status: 409 },
      );
    }
    throw err;
  }

  // Fetch community display info for the email
  const community = await prisma.user.findUnique({
    where: { id: communityId },
    select: { brandName: true, brandLogo: true, brandColors: true, name: true },
  });

  const communityLabel =
    community?.brandName ?? community?.name ?? "A community on RippleUGC";

  const baseUrl = process.env.NEXTAUTH_URL ?? "https://rippleugc.com";
  const acceptUrl = `${baseUrl}/invites/${token}`;

  // Resolve community logo to an absolute URL the email client can render.
  // Storage paths are signed with a 7-day TTL (AWS S3 max) so the image stays
  // visible for the full invite lifetime.
  let communityLogoForEmail: string | null = null;
  if (community?.brandLogo) {
    if (/^https?:\/\//.test(community.brandLogo)) {
      communityLogoForEmail = community.brandLogo;
    } else {
      try {
        communityLogoForEmail = await createSignedDownloadUrl(
          community.brandLogo,
          60 * 60 * 24 * 7,
        );
      } catch (err) {
        console.error("[community/invites] Failed to sign logo for email:", err);
      }
    }
  }

  const brandColors = (community?.brandColors ?? null) as
    | { primary?: string; secondary?: string }
    | null;

  // Send email (best-effort — don't fail the request if email fails)
  try {
    await sendBrandInviteEmail({
      to: email,
      brandName: communityLabel,
      brandLogo: communityLogoForEmail,
      brandColors,
      inviteCode: campaign.inviteCode ?? "",
      acceptUrl,
      expiresAt,
      paymentPerVideo: toNumOrNull(campaign.paymentPerVideo),
    });
  } catch (emailErr) {
    console.error("[community/invites] Failed to send invite email:", emailErr);
  }

  // If the invitee already has a creator account, also drop an in-app
  // notification. The `role === "BRAND"` case already returned 400 above, so
  // any surviving existingUser here is necessarily a creator.
  if (existingUser) {
    await createNotification({
      userId: existingUser.id,
      type: "BRAND_INVITE",
      title: `${communityLabel} invited you to their community`,
      body: "Click to accept the invite and join the community.",
      linkUrl: `/invites/${token}`,
    });
  }

  return NextResponse.json(
    {
      invite: {
        id: invite.id,
        email: invite.email,
        status: invite.status,
        expiresAt: invite.expiresAt.toISOString(),
        createdAt: invite.createdAt.toISOString(),
      },
    },
    { status: 201 },
  );
}

export async function GET() {
  // `viewerRole` is the caller's own server-resolved seat, echoed back so the
  // shared invite card (components/org/OrgInviteCreatorsCard) can gate its
  // Regenerate control on exactly what the server enforces. The two org kinds
  // used to disagree here — the brand rotate route was `requireBrandOwner`
  // (OWNER only) while this side's /api/community/invites/regenerate-code is
  // `requireCommunityLeader` (OWNER **or** MANAGER) — and the card carried a
  // per-lens branch for it. The 2026-08 owner decision ("only the team can
  // generate an invite link, not the student… community and brand should
  // match") widened the BRAND route to `requireBrandManager`; this side is
  // UNCHANGED, and the card now has one rule. See
  // __tests__/api/invite-regenerate-authority-parity.test.ts.
  const { communityId, teamRole, error } = await requireCommunityLeader();
  if (error) return error;

  // The community's single program campaign carries the shareable invite code
  // (the code-join counterpart to the per-email magic link). Joining via this
  // code adds a BrandMembership with brandId=communityId (see
  // app/api/campaigns/connect) — the same membership the email accept creates.
  const campaign = await getOrCreateBrandCampaign(communityId);

  const invites = await prisma.brandInvite.findMany({
    where: { brandId: communityId },
    orderBy: { createdAt: "desc" },
    take: 200,
    select: {
      id: true,
      email: true,
      status: true,
      acceptedBy: true,
      expiresAt: true,
      acceptedAt: true,
      createdAt: true,
    },
  });

  const now = new Date();
  const enriched = invites.map((i) => ({
    id: i.id,
    email: i.email,
    status: i.status,
    acceptedBy: i.acceptedBy,
    expiresAt: i.expiresAt.toISOString(),
    acceptedAt: i.acceptedAt?.toISOString() ?? null,
    createdAt: i.createdAt.toISOString(),
    expired: i.status === "PENDING" && i.expiresAt < now,
  }));

  return NextResponse.json({
    invites: enriched,
    inviteCode: campaign.inviteCode,
    viewerRole: teamRole,
  });
}
