/**
 * GET  /api/brand/campaigns — list all brand campaigns with aggregated stats
 * POST /api/brand/campaigns — create a new brand campaign
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import { toNumOrNull } from "@/lib/money";
import { createId } from "@paralleldrive/cuid2";

const createSchema = z.object({
  name: z.string().min(1).max(80),
  description: z.string().max(500).optional(),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, "Must be a valid hex color")
    .optional(),
  paymentPerVideo: z.number().min(0).optional(),
  viewBonuses: z
    .array(z.object({ views: z.number().min(0), bonus: z.number().min(0) }))
    .optional(),
});

export async function GET(_req: NextRequest) {
  // READ: any team member (owner OR manager) of the brand may list
  // campaigns. The list and the isProgramCampaign flag both key on the
  // resolved brandId — NOT the caller's userId (a team member's own id
  // matches zero campaigns and never flags the program row).
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;
  const brandId = brand.brandId;

  const campaigns = await prisma.campaign.findMany({
    where: { brandId },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      name: true,
      description: true,
      color: true,
      paymentPerVideo: true,
      viewBonuses: true,
      inviteCode: true,
      createdAt: true,
      // Auto pay-cycle cadence — lets the payments page flag campaigns whose
      // cycles are created automatically (manual cycles stay for one-offs).
      payCycleFrequency: true,
      // Owner id, only used server-side to derive isProgramCampaign below.
      userId: true,
      scheduledPosts: {
        where: { status: "PUBLISHED" },
        select: {
          userId: true,
          // Views come from the linked PlatformPost. `PostTarget.viewCount` is
          // write-dead since PR #1553 deleted its only writer, so this card's
          // "total views" read 0 for every campaign.
          targets: { select: { platformPost: { select: { viewCount: true } } } },
        },
      },
    },
  });

  const result = campaigns.map((campaign) => {
    const distinctCreatorIds = new Set(
      campaign.scheduledPosts.map((p) => p.userId)
    );

    // Sum over videos of each video's BEST platform, never the sum over its
    // cross-posted copies (owner 2026-11-03).
    const totalViews = campaign.scheduledPosts.reduce(
      (sum, post) =>
        sum +
        Math.max(0, ...post.targets.map((t) => t.platformPost?.viewCount ?? 0)),
      0
    );

    const {
      scheduledPosts: _,
      userId: ownerId,
      ...campaignFields
    } = campaign;

    return {
      ...campaignFields,
      // paymentPerVideo is a Decimal money column — serialize (audit P1-8).
      paymentPerVideo: toNumOrNull(campaignFields.paymentPerVideo),
      // True only for the brand's own program campaign (userId === brandId).
      // Creator-side copies inherit payCycleFrequency for display, but auto
      // cycles only ever mint on the program campaign — the payments page
      // uses this flag to gate auto-cycle UI to the right row.
      isProgramCampaign: ownerId === brandId,
      creatorCount: distinctCreatorIds.size,
      publishedPostCount: campaign.scheduledPosts.length,
      totalViews,
    };
  });

  return NextResponse.json(result);
}

export async function POST(req: NextRequest) {
  // MUTATE: owner OR manager may create a campaign (platform convention for
  // brand mutations). The new row is owned by the BRAND org (userId =
  // brandId), never by the team member who happened to click create.
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;
  const brandId = brand.brandId;

  // This creates a campaign with pay config (paymentPerVideo/viewBonuses) —
  // real money.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const { name, description, color, paymentPerVideo, viewBonuses } =
    parsed.data;

  // Check for duplicate campaign name under this brand. Only ACTIVE campaigns
  // collide — soft-archived ones are hidden and excluded from the cap, so their
  // name is free to reuse (mirrors the partial unique on (userId, name) WHERE
  // archivedAt IS NULL).
  const existing = await prisma.campaign.findFirst({
    where: { userId: brandId, name, archivedAt: null },
    select: { id: true },
  });
  if (existing) {
    return NextResponse.json(
      { error: "A UGC deal with that name already exists" },
      { status: 409 }
    );
  }

  const inviteCode = createId().slice(0, 8);

  const campaign = await prisma.campaign.create({
    data: {
      userId: brandId,
      brandId,
      name,
      description,
      color,
      paymentPerVideo,
      viewBonuses: viewBonuses ?? undefined,
      inviteCode,
      // Owner ruling 2026-07-29 ("Every brand, every campaign approves
      // videos."): a brand campaign created here holds creators' posts for
      // review out of the box, reviewable in the on-site Approvals queue.
      // Brand-adjustable afterwards via PATCH /api/brand/campaign.
      //
      // APP-LEVEL default, NOT a schema default — mirrors
      // lib/brand-campaign.ts's getOrCreateBrandCampaign and its viewFreezeDays
      // / cyclePayoutMode precedent. `Campaign.requireApproval @default(false)`
      // must stay false: it is the fail-closed floor a replica lands on when
      // lib/campaign/brand-approval-carry.ts carries nothing, and existing
      // campaigns must keep their current behaviour byte for byte.
      requireApproval: true,
      approvalMode: "ON_SITE",
    },
  });

  return NextResponse.json(
    // paymentPerVideo is a Decimal money column — serialize (audit P1-8).
    { ...campaign, paymentPerVideo: toNumOrNull(campaign.paymentPerVideo), inviteCode },
    { status: 201 }
  );
}
