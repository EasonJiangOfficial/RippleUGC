/**
 * GET    /api/campaigns/[id]/drive-watch — get watch folder config (or null)
 * POST   /api/campaigns/[id]/drive-watch — link a Drive folder to this campaign
 * PATCH  /api/campaigns/[id]/drive-watch — update settings
 * DELETE /api/campaigns/[id]/drive-watch — unlink folder, stop watching
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { requireProUser } from "@/lib/plan";
import { resolveActingUserId } from "@/lib/community";
import { prisma } from "@/lib/prisma";
import { z } from "zod";

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function verifyCampaignOwnership(campaignId: string, userId: string) {
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, userId },
  });
  return campaign;
}

// Ownership AND not-archived. POST (link a watch folder) must reject a
// soft-archived campaign: linking a Drive folder configures automatic
// scheduling, and an archived campaign is excluded from the plan count, so
// auto-importing posts into it would bypass the plan limit. GET/PATCH/DELETE
// keep using the plain ownership check so a downgraded user can still inspect
// and tear down a watch folder on an archived campaign.
async function verifyActiveCampaignOwnership(campaignId: string, userId: string) {
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, userId, archivedAt: null },
  });
  return campaign;
}

/** Fields safe to return to the client (omit encrypted tokens). */
function sanitizeWatchFolder(wf: {
  id: string;
  campaignId: string;
  folderId: string;
  folderName: string;
  // ULTRA two-folder flow (Inc 8/9): RAW = creator uploads, READY = VA-edited;
  // the watcher imports Ultra videos ONLY from READY (?? folderId fallback).
  rawFolderId: string | null;
  rawFolderName: string | null;
  readyFolderId: string | null;
  readyFolderName: string | null;
  lastCheckedAt: Date | null;
  isActive: boolean;
  scheduleInterval: number | null;
  scheduleStartTime: string | null;
  customTimes: string | null;
  timezone: string | null;
  autoApprove: boolean;
  postToAccountIds: string[];
  driveTokenExpiry: Date | null;
  // Per-platform defaults
  youtubePrivacy: string | null;
  youtubeCategoryId: string | null;
  youtubeMadeForKids: boolean | null;
  tiktokPrivacyLevel: string | null;
  tiktokAllowComment: boolean;
  tiktokAllowDuet: boolean;
  tiktokAllowStitch: boolean;
  tiktokIsBrandOrganic: boolean;
  tiktokIsBrandedContent: boolean;
  igTrialReelType: string | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: wf.id,
    campaignId: wf.campaignId,
    folderId: wf.folderId,
    folderName: wf.folderName,
    rawFolderId: wf.rawFolderId,
    rawFolderName: wf.rawFolderName,
    readyFolderId: wf.readyFolderId,
    readyFolderName: wf.readyFolderName,
    lastCheckedAt: wf.lastCheckedAt,
    isActive: wf.isActive,
    scheduleInterval: wf.scheduleInterval,
    scheduleStartTime: wf.scheduleStartTime,
    customTimes: wf.customTimes,
    timezone: wf.timezone,
    autoApprove: wf.autoApprove,
    postToAccountIds: wf.postToAccountIds,
    driveConnected: !!wf.driveTokenExpiry,
    // Per-platform defaults (returned to the UI so it can pre-fill settings)
    youtubePrivacy: wf.youtubePrivacy,
    youtubeCategoryId: wf.youtubeCategoryId,
    youtubeMadeForKids: wf.youtubeMadeForKids,
    tiktokPrivacyLevel: wf.tiktokPrivacyLevel,
    tiktokAllowComment: wf.tiktokAllowComment,
    tiktokAllowDuet: wf.tiktokAllowDuet,
    tiktokAllowStitch: wf.tiktokAllowStitch,
    tiktokIsBrandOrganic: wf.tiktokIsBrandOrganic,
    tiktokIsBrandedContent: wf.tiktokIsBrandedContent,
    igTrialReelType: wf.igTrialReelType,
    createdAt: wf.createdAt,
    updatedAt: wf.updatedAt,
  };
}

// ─── GET ──────────────────────────────────────────────────────────────────────

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { actingUserId: userId, error } = await resolveActingUserId();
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

// Validate an IANA timezone name by feeding it to Intl — throws for garbage.
function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
const timezoneField = z
  .string()
  .min(1)
  .max(64)
  .refine(isValidTimeZone, { message: "Invalid IANA timezone" });

// Per-platform settings sub-schemas (shared between create and patch)
const youtubeDefaultsSchema = z.object({
  youtubePrivacy: z.enum(["public", "unlisted", "private"]).optional(),
  youtubeCategoryId: z.string().min(1).optional(),
  youtubeMadeForKids: z.boolean().optional(),
});

const tiktokDefaultsSchema = z.object({
  tiktokPrivacyLevel: z
    .enum([
      "PUBLIC_TO_EVERYONE",
      "MUTUAL_FOLLOW_FRIENDS",
      "FOLLOWER_OF_CREATOR",
      "SELF_ONLY",
    ])
    .optional(),
  tiktokAllowComment: z.boolean().optional(),
  tiktokAllowDuet: z.boolean().optional(),
  tiktokAllowStitch: z.boolean().optional(),
  tiktokIsBrandOrganic: z.boolean().optional(),
  tiktokIsBrandedContent: z.boolean().optional(),
});

// Instagram folder default — the Trial Reel type stamped onto every
// auto-imported video's INSTAGRAM PostTargets. Nullable even on create:
// unlike TikTok privacy, null is a meaningful value (normal reels — the
// trial toggle off), so the UI can send it explicitly from either flow.
const instagramDefaultsSchema = z.object({
  igTrialReelType: z.enum(["manual", "performance"]).nullable().optional(),
});

// Google Drive file/folder ids are URL-safe base64-ish tokens: letters,
// digits, `-` and `_` only. Pinning the charset stops anything else (spaces,
// quotes, `'`/`)`) from being interpolated into the Drive `q=` list query.
const DRIVE_FOLDER_ID = z
  .string()
  .min(1)
  .regex(/^[a-zA-Z0-9_-]+$/, "Invalid Drive folder id");

const createSchema = z.object({
  folderId: DRIVE_FOLDER_ID,
  folderName: z.string().min(1),
  // ULTRA two-folder flow — optional so the classic single-folder setup is
  // untouched. Ids share the folderId charset pin (Drive `q=` query safety).
  rawFolderId: DRIVE_FOLDER_ID.optional(),
  rawFolderName: z.string().min(1).optional(),
  readyFolderId: DRIVE_FOLDER_ID.optional(),
  readyFolderName: z.string().min(1).optional(),
  scheduleInterval: z.number().int().positive().optional(),
  scheduleStartTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  customTimes: z.array(z.string()).optional(),
  timezone: timezoneField.optional(),
  postToAccountIds: z.array(z.string()).min(1),
  autoApprove: z.boolean().optional(),
})
  .merge(youtubeDefaultsSchema)
  .merge(tiktokDefaultsSchema)
  .merge(instagramDefaultsSchema);

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  // Linking a Drive watch folder activates Pro-only Google Drive auto-import.
  // The UI greys this section out for Free users; this is the real server gate.
  // GET (read config) + DELETE (stop watching) stay session-only so a
  // downgraded user can still inspect and remove an existing watch folder.
  const { userId, error } = await requireProUser();
  if (error) return error;

  const { id } = await params;

  const campaign = await verifyActiveCampaignOwnership(id, userId!);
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

  const {
    folderId, folderName, scheduleInterval, scheduleStartTime, customTimes,
    timezone,
    rawFolderId, rawFolderName, readyFolderId, readyFolderName,
    postToAccountIds, autoApprove,
    youtubePrivacy, youtubeCategoryId, youtubeMadeForKids,
    tiktokPrivacyLevel, tiktokAllowComment, tiktokAllowDuet, tiktokAllowStitch,
    tiktokIsBrandOrganic, tiktokIsBrandedContent,
    igTrialReelType,
  } = parsed.data;

  // Build the per-platform defaults object (only include if provided)
  const platformDefaults = {
    ...(timezone !== undefined ? { timezone } : {}),
    ...(youtubePrivacy !== undefined ? { youtubePrivacy } : {}),
    ...(youtubeCategoryId !== undefined ? { youtubeCategoryId } : {}),
    ...(youtubeMadeForKids !== undefined ? { youtubeMadeForKids } : {}),
    ...(tiktokPrivacyLevel !== undefined ? { tiktokPrivacyLevel } : {}),
    ...(tiktokAllowComment !== undefined ? { tiktokAllowComment } : {}),
    ...(tiktokAllowDuet !== undefined ? { tiktokAllowDuet } : {}),
    ...(tiktokAllowStitch !== undefined ? { tiktokAllowStitch } : {}),
    ...(tiktokIsBrandOrganic !== undefined ? { tiktokIsBrandOrganic } : {}),
    ...(tiktokIsBrandedContent !== undefined ? { tiktokIsBrandedContent } : {}),
    ...(igTrialReelType !== undefined ? { igTrialReelType } : {}),
  };

  // ULTRA two-folder fields (only include if provided — additive).
  const ultraFolderFields = {
    ...(rawFolderId !== undefined ? { rawFolderId } : {}),
    ...(rawFolderName !== undefined ? { rawFolderName } : {}),
    ...(readyFolderId !== undefined ? { readyFolderId } : {}),
    ...(readyFolderName !== undefined ? { readyFolderName } : {}),
  };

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
          ...platformDefaults,
          ...ultraFolderFields,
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
          ...platformDefaults,
          ...ultraFolderFields,
        },
      });

  return NextResponse.json(sanitizeWatchFolder(watchFolder), { status: existing ? 200 : 201 });
}

// ─── PATCH ────────────────────────────────────────────────────────────────────

const patchSchema = z.object({
  folderId: DRIVE_FOLDER_ID.optional(),
  folderName: z.string().min(1).optional(),
  // ULTRA two-folder flow (null clears → back to single-folder behavior).
  // Flows through the generic `value !== undefined` loop below.
  rawFolderId: DRIVE_FOLDER_ID.nullable().optional(),
  rawFolderName: z.string().min(1).nullable().optional(),
  readyFolderId: DRIVE_FOLDER_ID.nullable().optional(),
  readyFolderName: z.string().min(1).nullable().optional(),
  scheduleInterval: z.number().int().positive().nullable().optional(),
  scheduleStartTime: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(),
  customTimes: z.array(z.string()).nullable().optional(),
  timezone: timezoneField.nullable().optional(),
  postToAccountIds: z.array(z.string()).min(1).optional(),
  autoApprove: z.boolean().optional(),
  isActive: z.boolean().optional(),
  // Per-platform defaults (nullable means "clear the value")
  youtubePrivacy: z.enum(["public", "unlisted", "private"]).nullable().optional(),
  youtubeCategoryId: z.string().min(1).nullable().optional(),
  youtubeMadeForKids: z.boolean().nullable().optional(),
  tiktokPrivacyLevel: z
    .enum([
      "PUBLIC_TO_EVERYONE",
      "MUTUAL_FOLLOW_FRIENDS",
      "FOLLOWER_OF_CREATOR",
      "SELF_ONLY",
    ])
    .nullable()
    .optional(),
  tiktokAllowComment: z.boolean().optional(),
  tiktokAllowDuet: z.boolean().optional(),
  tiktokAllowStitch: z.boolean().optional(),
  tiktokIsBrandOrganic: z.boolean().optional(),
  tiktokIsBrandedContent: z.boolean().optional(),
  // Instagram Trial Reel default (null clears it → normal reels)
  igTrialReelType: z.enum(["manual", "performance"]).nullable().optional(),
});

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  // Updating watch-folder settings (schedule, isActive, post targets) is
  // Pro-only Drive auto-import config — same gate as POST. Pro-check runs
  // before body parse / mutation. DELETE stays session-only so a downgraded
  // user can still tear the folder down.
  const { userId, error } = await requireProUser();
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
