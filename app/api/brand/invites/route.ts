/**
 * POST /api/brand/invites — send a magic-link invite to a creator
 * GET  /api/brand/invites — list invites for the brand's campaign
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { toNumOrNull } from "@/lib/money";
import { requireBrandSession } from "@/lib/brand-auth";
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
  const { brandId, error } = await requireBrandSession();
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

  // Get or create the brand's single UGC-program Campaign
  const campaign = await getOrCreateBrandCampaign(brandId!);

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
        brandId_creatorId: { brandId: brandId!, creatorId: existingUser.id },
      },
      select: { id: true },
    });
    if (existingMembership) {
      return NextResponse.json(
        { error: "This creator is already in your program" },
        { status: 409 },
      );
    }
  }

  // Check-then-create for a pending invite. Two concurrent callers could
  // both pass the check and create duplicate rows. We wrap both steps in a
  // Serializable transaction so the DB rejects (with a serialization error)
  // any concurrent second writer; we then surface it as a 409.
  //
  // Tradeoff: Serializable is slightly slower than the default READ
  // COMMITTED, but this is a low-frequency write path (a user manually
  // clicking "Invite") so correctness wins.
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
            brandId: brandId!,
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
            brandId: brandId!,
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
    // serialize access due to concurrent update"). Prisma wraps these —
    // treat ANY tx failure after the check as a duplicate-invite conflict:
    // the alternative (500) would leak a crash on a legitimate race.
    const msg = err instanceof Error ? err.message : "";
    if (/could not serialize|40001|unique constraint/i.test(msg)) {
      return NextResponse.json(
        { error: "An invite has already been sent to this email" },
        { status: 409 },
      );
    }
    throw err;
  }

  // Fetch brand display info for the email
  const brand = await prisma.user.findUnique({
    where: { id: brandId! },
    select: { brandName: true, brandLogo: true, brandColors: true, name: true },
  });

  const brandLabel =
    brand?.brandName ?? brand?.name ?? "A brand on RippleUGC";

  const baseUrl = process.env.NEXTAUTH_URL ?? "https://rippleugc.com";
  const acceptUrl = `${baseUrl}/invites/${token}`;

  // Resolve brand logo to an absolute URL the email client can render.
  // Storage paths are signed with a 7-day TTL (AWS S3 max) so the image
  // stays visible for the full invite lifetime.
  let brandLogoForEmail: string | null = null;
  if (brand?.brandLogo) {
    if (/^https?:\/\//.test(brand.brandLogo)) {
      brandLogoForEmail = brand.brandLogo;
    } else {
      try {
        brandLogoForEmail = await createSignedDownloadUrl(
          brand.brandLogo,
          60 * 60 * 24 * 7,
        );
      } catch (err) {
        console.error("[brand/invites] Failed to sign brand logo for email:", err);
      }
    }
  }

  const brandColors = (brand?.brandColors ?? null) as
    | { primary?: string; secondary?: string }
    | null;

  // Send email (best-effort — don't fail the request if email fails)
  try {
    await sendBrandInviteEmail({
      to: email,
      brandName: brandLabel,
      brandLogo: brandLogoForEmail,
      brandColors,
      inviteCode: campaign.inviteCode ?? "",
      acceptUrl,
      expiresAt,
      paymentPerVideo: toNumOrNull(campaign.paymentPerVideo),
    });
  } catch (emailErr) {
    console.error("[brand/invites] Failed to send invite email:", emailErr);
  }

  // If the invitee already has a creator account, also drop an in-app
  // notification. The `role === "BRAND"` case already returned 400 above, so
  // any surviving existingUser here is necessarily a creator.
  if (existingUser) {
    await createNotification({
      userId: existingUser.id,
      type: "BRAND_INVITE",
      title: `${brandLabel} invited you to their UGC program`,
      body: "Click to accept the invite and join the UGC deal.",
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
  // READ: any org member (owner OR manager) may list the invites — the same
  // authority that may SEND one. `viewerRole` is the caller's own
  // server-resolved seat, echoed back so the shared invite card can gate the
  // team-level Regenerate control on exactly what the server enforces
  // (POST /api/brand/campaign/regenerate-code → requireBrandManager, i.e.
  // OWNER or MANAGER — it was requireBrandOwner until the 2026-08 owner
  // decision matched it to the community sibling). Mirrors
  // the `viewerRole` GET /api/brand/team already returns for OrgTeamCard. It
  // discloses nothing the caller does not already know about themselves, and
  // widens no permission: every mutation still re-resolves its own guard.
  const { brandId, teamRole, error } = await requireBrandSession();
  if (error) return error;

  const invites = await prisma.brandInvite.findMany({
    where: { brandId: brandId! },
    orderBy: { createdAt: "desc" },
    take: 200,
    include: {
      campaign: { select: { id: true, name: true, color: true, inviteCode: true } },
      brand: { select: { id: true, brandName: true, brandLogo: true } },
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
    campaign: i.campaign,
    brand: i.brand,
  }));

  return NextResponse.json({ invites: enriched, viewerRole: teamRole });
}
