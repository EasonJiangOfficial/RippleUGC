/**
 * Brand-scoped messaging configuration.
 *
 * GET   /api/brand/messaging       → list messaging integrations on the brand's master campaign
 * PATCH /api/brand/messaging       → update channel/approval/mention settings on an existing integration
 *
 * Mutations require OWNER role. MANAGERs can read but not modify.
 *
 * Creator copies of this brand's campaigns (rows where `brandId = thisBrand`
 * but `userId != thisBrand`) all route their feedback to this config — that
 * resolution happens in `lib/messaging/index.ts`. This file only reads/writes
 * the brand's master row.
 *
 * Initial connection still happens through the existing Discord/Slack OAuth
 * callbacks (which upsert CampaignMessaging by campaignId). For brands we
 * ensure those callbacks target the master campaign ID returned from
 * `getOrCreateBrandCampaign(brandId)`.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession, requireBrandOwner } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { getOrCreateBrandCampaign } from "@/lib/brand-campaign";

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
} as const;

// ─── GET ───────────────────────────────────────────────────────────────────

export async function GET() {
  const session = await requireBrandSession();
  if (session.error) return session.error;

  const campaign = await getOrCreateBrandCampaign(session.brandId);

  const integrations = await prisma.campaignMessaging.findMany({
    where: { campaignId: campaign.id },
    select: messagingSelect,
  });

  return NextResponse.json({ campaignId: campaign.id, integrations });
}

// ─── PATCH ─────────────────────────────────────────────────────────────────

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

export async function PATCH(req: NextRequest) {
  const session = await requireBrandOwner();
  if (session.error) return session.error;

  const body = await req.json().catch(() => null);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }
  const { messagingId, ...data } = parsed.data;

  const campaign = await getOrCreateBrandCampaign(session.brandId);

  const integration = await prisma.campaignMessaging.findFirst({
    where: { id: messagingId, campaignId: campaign.id },
  });
  if (!integration) {
    return NextResponse.json({ error: "Integration not found" }, { status: 404 });
  }

  const updated = await prisma.campaignMessaging.update({
    where: { id: messagingId },
    data,
    select: messagingSelect,
  });

  return NextResponse.json(updated);
}
