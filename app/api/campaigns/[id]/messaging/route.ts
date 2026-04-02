/**
 * GET  /api/campaigns/[id]/messaging — list messaging integrations
 * PATCH /api/campaigns/[id]/messaging — update messaging config
 * DELETE /api/campaigns/[id]/messaging?messagingId=xxx — remove integration
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { z } from "zod";

// ─── GET ────────────────────────────────────────────────────────────────────

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: userId! },
  });
  if (!campaign) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  const integrations = await prisma.campaignMessaging.findMany({
    where: { campaignId: id },
    select: {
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
    },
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

  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: userId! },
  });
  if (!campaign) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  const body = await req.json();
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }

  const { messagingId, ...data } = parsed.data;

  // Verify the integration belongs to this campaign
  const integration = await prisma.campaignMessaging.findFirst({
    where: { id: messagingId, campaignId: id },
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

  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: userId! },
  });
  if (!campaign) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  const integration = await prisma.campaignMessaging.findFirst({
    where: { id: messagingId, campaignId: id },
  });
  if (!integration) {
    return NextResponse.json({ error: "Integration not found" }, { status: 404 });
  }

  await prisma.campaignMessaging.delete({ where: { id: messagingId } });

  return NextResponse.json({ ok: true });
}
