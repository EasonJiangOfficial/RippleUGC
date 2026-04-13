/**
 * GET  /api/campaigns/[id]/messaging — list messaging integrations
 * PATCH /api/campaigns/[id]/messaging — update messaging config
 * DELETE /api/campaigns/[id]/messaging?messagingId=xxx — remove integration
 *
 * Brand-campaign rule:
 *   - When a campaign has `brandId != null`, messaging config is owned by the
 *     BRAND's master campaign. Creators may only READ the config (returned
 *     as a read-only snapshot of the brand's master). POST/PATCH/DELETE from
 *     anyone other than the brand are rejected with 403. Brands should use
 *     `/api/brand/messaging` to manage their config.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { z } from "zod";

// ─── Helpers ───────────────────────────────────────────────────────────────

const messagingSelect = {
  id: true,
  platform: true,
  guildId: true,
  guildName: true,
  channelId: true,
  channelName: true,
  slackTeamId: true,
  slackTeamName: true,
  slackChannelId: true,
  slackChannelName: true,
  approvalRequired: true,
  approvalTimeoutAction: true,
  mentionUserIds: true,
  mentionRoleIds: true,
  createdAt: true,
  // Omit tokens
} as const;

/**
 * Resolve the campaign that owns messaging config, taking the brand-master
 * indirection into account. Returns null if the campaign isn't found.
 */
async function resolveMessagingCampaign(campaignId: string) {
  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: { id: true, userId: true, brandId: true },
  });
  if (!campaign) return null;

  if (!campaign.brandId) {
    return { ...campaign, sourceCampaignId: campaign.id, isBrandCampaign: false };
  }

  const master = await prisma.campaign.findFirst({
    where: { brandId: campaign.brandId, userId: campaign.brandId },
    select: { id: true },
  });
  return {
    ...campaign,
    sourceCampaignId: master?.id ?? campaign.id,
    isBrandCampaign: true,
  };
}

// ─── GET ────────────────────────────────────────────────────────────────────

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const resolved = await resolveMessagingCampaign(id);
  if (!resolved) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  // Access check: caller must own the campaign row OR be the brand that owns
  // the brand-campaign. We allow creators to READ (even though they won't own
  // the source messaging rows) so they can see the read-only indicator.
  const isOwner = resolved.userId === userId;
  const isBrand = resolved.brandId === userId;
  if (!isOwner && !isBrand) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  const integrations = await prisma.campaignMessaging.findMany({
    where: { campaignId: resolved.sourceCampaignId },
    select: messagingSelect,
  });

  return NextResponse.json(integrations);
}

// ─── PATCH ──────────────────────────────────────────────────────────────────

const patchSchema = z.object({
  messagingId: z.string(),
  channelId: z.string().optional(),
  channelName: z.string().optional(),
  slackChannelId: z.string().optional(),
  slackChannelName: z.string().optional(),
  approvalRequired: z.boolean().optional(),
  approvalTimeoutAction: z.enum(["AUTO_APPROVE", "AUTO_REJECT"]).optional(),
  mentionUserIds: z.array(z.string()).optional(),
  mentionRoleIds: z.array(z.string()).optional(),
});

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const resolved = await resolveMessagingCampaign(id);
  if (!resolved) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  // Brand campaigns: only the brand can mutate. Creators get 403 with a
  // helpful error so the UI knows to show read-only state.
  if (resolved.isBrandCampaign && resolved.brandId !== userId) {
    return NextResponse.json(
      { error: "Brand controls messaging for this campaign" },
      { status: 403 },
    );
  }

  // Personal campaigns: caller must own the campaign row.
  if (!resolved.isBrandCampaign && resolved.userId !== userId) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  const body = await req.json();
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }

  const { messagingId, ...data } = parsed.data;

  // Verify the integration belongs to the source campaign (brand master or
  // own campaign).
  const integration = await prisma.campaignMessaging.findFirst({
    where: { id: messagingId, campaignId: resolved.sourceCampaignId },
  });
  if (!integration) {
    return NextResponse.json({ error: "Integration not found" }, { status: 404 });
  }

  const updated = await prisma.campaignMessaging.update({
    where: { id: messagingId },
    data,
  });

  return NextResponse.json(updated);
}

// ─── DELETE ─────────────────────────────────────────────────────────────────

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;
  const messagingId = req.nextUrl.searchParams.get("messagingId");
  if (!messagingId) {
    return NextResponse.json({ error: "messagingId required" }, { status: 400 });
  }

  const resolved = await resolveMessagingCampaign(id);
  if (!resolved) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  if (resolved.isBrandCampaign && resolved.brandId !== userId) {
    return NextResponse.json(
      { error: "Brand controls messaging for this campaign" },
      { status: 403 },
    );
  }

  if (!resolved.isBrandCampaign && resolved.userId !== userId) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  const integration = await prisma.campaignMessaging.findFirst({
    where: { id: messagingId, campaignId: resolved.sourceCampaignId },
  });
  if (!integration) {
    return NextResponse.json({ error: "Integration not found" }, { status: 404 });
  }

  await prisma.campaignMessaging.delete({ where: { id: messagingId } });

  return NextResponse.json({ ok: true });
}
