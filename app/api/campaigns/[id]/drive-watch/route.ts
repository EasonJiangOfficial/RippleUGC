/**
 * GET    /api/campaigns/[id]/drive-watch — get watch folder config (or null)
 * POST   /api/campaigns/[id]/drive-watch — link a Drive folder to this campaign
 * PATCH  /api/campaigns/[id]/drive-watch — update settings
 * DELETE /api/campaigns/[id]/drive-watch — unlink folder, stop watching
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { z } from "zod";

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function verifyCampaignOwnership(campaignId: string, userId: string) {
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, userId },
  });
  return campaign;
}

/** Fields safe to return to the client (omit encrypted tokens). */
function sanitizeWatchFolder(wf: {
  id: string;
  campaignId: string;
  folderId: string;
  folderName: string;
  lastCheckedAt: Date | null;
  isActive: boolean;
  scheduleInterval: number | null;
  scheduleStartTime: string | null;
  customTimes: string | null;
  autoApprove: boolean;
  postToAccountIds: string[];
  driveTokenExpiry: Date | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: wf.id,
    campaignId: wf.campaignId,
    folderId: wf.folderId,
    folderName: wf.folderName,
    lastCheckedAt: wf.lastCheckedAt,
    isActive: wf.isActive,
    scheduleInterval: wf.scheduleInterval,
    scheduleStartTime: wf.scheduleStartTime,
    customTimes: wf.customTimes,
    autoApprove: wf.autoApprove,
    postToAccountIds: wf.postToAccountIds,
    driveConnected: !!wf.driveTokenExpiry,
    createdAt: wf.createdAt,
    updatedAt: wf.updatedAt,
  };
}

// ─── GET ──────────────────────────────────────────────────────────────────────

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const campaign = await verifyCampaignOwnership(id, userId!);
  if (!campaign) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  const watchFolder = await prisma.driveWatchFolder.findUnique({
    where: { campaignId: id },
  });

  if (!watchFolder) {
    return NextResponse.json(null);
  }

  return NextResponse.json(sanitizeWatchFolder(watchFolder));
}

// ─── POST ─────────────────────────────────────────────────────────────────────

const createSchema = z.object({
  folderId: z.string().min(1),
  folderName: z.string().min(1),
  scheduleInterval: z.number().int().positive().optional(),
  scheduleStartTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  customTimes: z.array(z.string()).optional(),
  postToAccountIds: z.array(z.string()).min(1),
  autoApprove: z.boolean().optional(),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const campaign = await verifyCampaignOwnership(id, userId!);
  if (!campaign) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  const body = await req.json();
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid input", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const { folderId, folderName, scheduleInterval, scheduleStartTime, customTimes, postToAccountIds, autoApprove } =
    parsed.data;

  // Check if a watch folder already exists for this campaign (may have been
  // created during OAuth with empty folder info)
  const existing = await prisma.driveWatchFolder.findUnique({
    where: { campaignId: id },
  });

  const watchFolder = existing
    ? await prisma.driveWatchFolder.update({
        where: { campaignId: id },
        data: {
          folderId,
          folderName,
          scheduleInterval: scheduleInterval ?? null,
          scheduleStartTime: scheduleStartTime ?? null,
          customTimes: customTimes ? JSON.stringify(customTimes) : null,
          postToAccountIds,
          autoApprove: autoApprove ?? true,
          isActive: true,
        },
      })
    : await prisma.driveWatchFolder.create({
        data: {
          userId: userId!,
          campaignId: id,
          folderId,
          folderName,
          scheduleInterval: scheduleInterval ?? null,
          scheduleStartTime: scheduleStartTime ?? null,
          customTimes: customTimes ? JSON.stringify(customTimes) : null,
          postToAccountIds,
          autoApprove: autoApprove ?? true,
          isActive: true,
          lastCheckedAt: new Date(),
        },
      });

  return NextResponse.json(sanitizeWatchFolder(watchFolder), { status: existing ? 200 : 201 });
}

// ─── PATCH ────────────────────────────────────────────────────────────────────

const patchSchema = z.object({
  folderId: z.string().min(1).optional(),
  folderName: z.string().min(1).optional(),
  scheduleInterval: z.number().int().positive().nullable().optional(),
  scheduleStartTime: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(),
  customTimes: z.array(z.string()).nullable().optional(),
  postToAccountIds: z.array(z.string()).min(1).optional(),
  autoApprove: z.boolean().optional(),
  isActive: z.boolean().optional(),
});

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const campaign = await verifyCampaignOwnership(id, userId!);
  if (!campaign) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  const existing = await prisma.driveWatchFolder.findUnique({
    where: { campaignId: id },
  });
  if (!existing) {
    return NextResponse.json(
      { error: "No Drive watch folder configured for this campaign" },
      { status: 404 },
    );
  }

  const body = await req.json();
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid input", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const data: Record<string, unknown> = {};
  const { customTimes, ...rest } = parsed.data;

  // Only include explicitly provided fields
  for (const [key, value] of Object.entries(rest)) {
    if (value !== undefined) {
      data[key] = value;
    }
  }

  if (customTimes !== undefined) {
    data.customTimes = customTimes ? JSON.stringify(customTimes) : null;
  }

  const updated = await prisma.driveWatchFolder.update({
    where: { campaignId: id },
    data,
  });

  return NextResponse.json(sanitizeWatchFolder(updated));
}

// ─── DELETE ───────────────────────────────────────────────────────────────────

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const campaign = await verifyCampaignOwnership(id, userId!);
  if (!campaign) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  const existing = await prisma.driveWatchFolder.findUnique({
    where: { campaignId: id },
  });
  if (!existing) {
    return NextResponse.json(
      { error: "No Drive watch folder configured for this campaign" },
      { status: 404 },
    );
  }

  await prisma.driveWatchFolder.delete({ where: { campaignId: id } });

  return NextResponse.json({ ok: true });
}
