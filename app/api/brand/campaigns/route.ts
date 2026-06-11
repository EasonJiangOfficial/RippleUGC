/**
 * GET  /api/brand/campaigns — list all brand campaigns with aggregated stats
 * POST /api/brand/campaigns — create a new brand campaign
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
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
  const { userId, error } = await requireSession();
  if (error) return error;

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { role: true },
  });

  if (!user || user.role !== "BRAND") {
    return NextResponse.json(
      { error: "Access denied. Brand account required." },
      { status: 403 }
    );
  }

  const campaigns = await prisma.campaign.findMany({
    where: { brandId: userId! },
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
          targets: { select: { viewCount: true } },
        },
      },
    },
  });

  const result = campaigns.map((campaign) => {
    const distinctCreatorIds = new Set(
      campaign.scheduledPosts.map((p) => p.userId)
    );

    const totalViews = campaign.scheduledPosts.reduce(
      (sum, post) =>
        sum +
        post.targets.reduce((tSum, t) => tSum + (t.viewCount ?? 0), 0),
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
      isProgramCampaign: ownerId === userId,
      creatorCount: distinctCreatorIds.size,
      publishedPostCount: campaign.scheduledPosts.length,
      totalViews,
    };
  });

  return NextResponse.json(result);
}

export async function POST(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { role: true },
  });

  if (!user || user.role !== "BRAND") {
    return NextResponse.json(
      { error: "Access denied. Brand account required." },
      { status: 403 }
    );
  }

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
    where: { userId: userId!, name, archivedAt: null },
    select: { id: true },
  });
  if (existing) {
    return NextResponse.json(
      { error: "A campaign with that name already exists" },
      { status: 409 }
    );
  }

  const inviteCode = createId().slice(0, 8);

  const campaign = await prisma.campaign.create({
    data: {
      userId: userId!,
      brandId: userId!,
      name,
      description,
      color,
      paymentPerVideo,
      viewBonuses: viewBonuses ?? undefined,
      inviteCode,
    },
  });

  return NextResponse.json(
    // paymentPerVideo is a Decimal money column — serialize (audit P1-8).
    { ...campaign, paymentPerVideo: toNumOrNull(campaign.paymentPerVideo), inviteCode },
    { status: 201 }
  );
}
