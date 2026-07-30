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
import {
  sessionControlsCampaign,
  connectedAccountScopeWhere,
} from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";
import { isOrgRootBrandCampaign } from "@/lib/campaigns/creator-scope";
import {
  verifyDriveFolders,
  checkReadyFolderDistinct,
  isRecordNotFoundError,
  DRIVE_FOLDER_ID,
  FOLDER_NAME,
  type DriveFolderCheck,
} from "@/lib/drive/watch-folder-validation";
import { resolvePostToAccountIds } from "@/lib/drive/post-to-account-ids";
import { z } from "zod";

// ─── Helpers ──────────────────────────────────────────────────────────────────
//
// The Drive-folder validation helpers (verifyDriveFolders, checkReadyFolderDistinct,
// isRecordNotFoundError, DRIVE_FOLDER_ID, FOLDER_NAME) now live in
// lib/drive/watch-folder-validation.ts so the editor/admin route
// (app/api/editor/creators/[creatorId]/drive-watch/route.ts) enforces the SAME
// invariants. Behavior here is unchanged — the full drive-watch suite proves it.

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
  const {
    actingUserId: userId,
    scopeOrgId,
    impersonating,
    error,
  } = await resolveActingUserId();
  if (error) return error;

  const { id } = await params;

  const campaign = await verifyCampaignOwnership(id, userId!);
  if (!campaign) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  // Impersonation scope (TENANT-BOUND): a leader "viewing as" member M must not
  // read the Drive folder ids/names, target account ids, or scheduling config of
  // a campaign owned by ANOTHER brand M belongs to. Admit iff the campaign's
  // owning org === the bound org (`scopeOrgId`) — same 404 as the ownership miss
  // (no enumeration oracle). No-op off-impersonation → self-access byte-identical.
  if (impersonating && !(await sessionControlsCampaign(scopeOrgId!, campaign))) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  const watchFolder = await prisma.driveWatchFolder.findUnique({
    where: { campaignId: id },
  });

  if (!watchFolder) {
    return NextResponse.json(null);
  }

  // REASSIGNMENT ESCAPE (codex F2-r4): postToAccountIds is a stored ID ARRAY, not
  // a Prisma relation, so the relation-reassignment sweep never rescoped it. Under
  // View-as, an id here whose connectedAccount was REASSIGNED to ANOTHER org's
  // campaign after it was added must NOT be serialized to the bound org's leader.
  // Intersect the array with accounts whose CURRENT campaign is owned by the bound
  // org, read RELATIONALLY at request time (`connectedAccountScopeWhere`). No-op
  // off-impersonation → self-access byte-identical.
  let responseFolder = watchFolder;
  if (impersonating && watchFolder.postToAccountIds.length > 0) {
    const accountScopeWhere = await connectedAccountScopeWhere(scopeOrgId!, userId!);
    const scopedAccounts = await prisma.connectedAccount.findMany({
      where: { id: { in: watchFolder.postToAccountIds }, ...accountScopeWhere },
      select: { id: true },
    });
    const scopedIds = new Set(scopedAccounts.map((a) => a.id));
    responseFolder = {
      ...watchFolder,
      postToAccountIds: watchFolder.postToAccountIds.filter((aid) =>
        scopedIds.has(aid),
      ),
    };
  }

  return NextResponse.json(sanitizeWatchFolder(responseFolder));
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

// DRIVE_FOLDER_ID (Drive `q=` charset pin) and FOLDER_NAME (blank-name guard)
// are imported from lib/drive/watch-folder-validation.ts — see the top-of-file
// import. Shared with the editor/admin route so both enforce the same pins.

const createSchema = z.object({
  folderId: DRIVE_FOLDER_ID,
  folderName: FOLDER_NAME,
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

  // Dual-account F1 (task #75 D5): linking a Drive watch folder wires RECURRING
  // auto-import into this campaign. It must never target a brand org's ROOT
  // program campaign (userId === brandId) — every auto-imported post would mint
  // a self-payment pay-cycle entry (creatorId === brandId). The ownership check
  // above still matches that row for an isCreatorEnabled brand owner, so guard
  // here and return the SAME neutral 404 (no enumeration oracle).
  if (isOrgRootBrandCampaign(campaign)) {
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
    postToAccountIds: submittedPostToAccountIds, autoApprove,
    youtubePrivacy, youtubeCategoryId, youtubeMadeForKids,
    tiktokPrivacyLevel, tiktokAllowComment, tiktokAllowDuet, tiktokAllowStitch,
    tiktokIsBrandOrganic, tiktokIsBrandedContent,
    igTrialReelType,
  } = parsed.data;

  // #SEC-1 (cross-tenant publish): every id in postToAccountIds MUST belong to
  // the caller. Without this, a Pro user could POST another org's
  // connectedAccount id here; the drive-watch worker loads targets by id and
  // publishes this campaign's imported videos onto the FOREIGN social account.
  // Mirror the ownership check the normal post routes already enforce
  // (app/api/posts/[id]/route.ts) — reject with 422 and persist NOTHING.
  //
  // The lookup deliberately does NOT filter on userId: resolvePostToAccountIds
  // has to tell a FOREIGN row (exists, someone else's → reject) apart from a
  // GHOST id (no row at all → prune). See lib/drive/post-to-account-ids.ts.
  const accountRows = await prisma.connectedAccount.findMany({
    where: { id: { in: submittedPostToAccountIds } },
    select: { id: true, userId: true },
  });
  const resolvedAccounts = resolvePostToAccountIds({
    submittedIds: submittedPostToAccountIds,
    existingRows: accountRows,
    callerUserId: userId!,
  });
  if (!resolvedAccounts.ok) {
    return NextResponse.json({ error: resolvedAccounts.error }, { status: 422 });
  }
  if (resolvedAccounts.prunedIds.length > 0) {
    console.warn(
      `[drive-watch POST ${id}] pruned ${resolvedAccounts.prunedIds.length} stale postToAccountIds (no ConnectedAccount row): ${resolvedAccounts.prunedIds.join(", ")}`,
    );
  }
  const postToAccountIds = resolvedAccounts.accountIds;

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

  // R2 (raw-guard): reject a config whose EFFECTIVE (post-merge) READY folder
  // aliases the main or RAW folder — that would auto-import unedited footage.
  // POST always overwrites folderId; rawFolderId/readyFolderId are additive on
  // update, so they fall back to the existing row when this body omits them.
  const postAliasError = checkReadyFolderDistinct({
    folderId,
    rawFolderId:
      rawFolderId !== undefined ? rawFolderId : existing?.rawFolderId ?? null,
    readyFolderId:
      readyFolderId !== undefined ? readyFolderId : existing?.readyFolderId ?? null,
  });
  if (postAliasError) {
    return NextResponse.json(
      {
        error: "Drive folder validation failed",
        fieldErrors: { readyFolderId: postAliasError },
      },
      { status: 422 },
    );
  }

  // #712: verify the provided ULTRA folder ids against Drive BEFORE writing, so
  // a typo'd id is caught here (422) instead of silently failing later at poll
  // time. The credential lives on the existing DriveWatchFolder row (created at
  // OAuth); when absent the verification fails open with a warning (see helper).
  const postChecks: DriveFolderCheck[] = [];
  if (rawFolderId !== undefined) postChecks.push({ field: "rawFolderId", id: rawFolderId });
  if (readyFolderId !== undefined) postChecks.push({ field: "readyFolderId", id: readyFolderId });
  // #SEC-4: the worker imports from `readyFolderId ?? folderId`, so when READY
  // is not set the legacy `folderId` IS the effective import source and must be
  // verified too. Previously it got only charset validation, so a nonexistent
  // id — or a FILE id — saved cleanly and only failed at poll time.
  if (readyFolderId === undefined) postChecks.push({ field: "folderId", id: folderId });
  const verification = await verifyDriveFolders(existing?.id ?? null, postChecks);
  if (!verification.ok) {
    return NextResponse.json(
      { error: "Drive folder validation failed", fieldErrors: verification.fieldErrors },
      { status: 422 },
    );
  }

  // #SEC-5: pin the credential identity between validate and write. A concurrent
  // OAuth reconnect rotates driveRefreshToken (a plain token REFRESH only swaps
  // the short-lived access token, so guarding on the refresh token never
  // false-positives on our own refresh). If it changed since we read `existing`,
  // the folder ids we just validated against account-A's Drive would be written
  // against account-B's credentials — make the write conditional so that 0-row
  // miss becomes a 409 retry instead. Only guard a real verified save.
  const postCredentialGuard =
    existing && verification.verified && typeof existing.driveRefreshToken === "string"
      ? { driveRefreshToken: existing.driveRefreshToken }
      : {};

  let watchFolder;
  if (existing) {
    try {
      watchFolder = await prisma.driveWatchFolder.update({
        where: { campaignId: id, ...postCredentialGuard },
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
      });
    } catch (err) {
      if (isRecordNotFoundError(err)) {
        return NextResponse.json(
          { error: "Drive account changed during save, please retry" },
          { status: 409 },
        );
      }
      throw err;
    }
  } else {
    watchFolder = await prisma.driveWatchFolder.create({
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
  }

  const postPayload = sanitizeWatchFolder(watchFolder);
  return NextResponse.json(
    verification.warning
      ? { ...postPayload, driveValidationWarning: verification.warning }
      : postPayload,
    { status: existing ? 200 : 201 },
  );
}

// ─── PATCH ────────────────────────────────────────────────────────────────────

const patchSchema = z.object({
  folderId: DRIVE_FOLDER_ID.optional(),
  folderName: FOLDER_NAME.optional(),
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

  // Dual-account F1 (task #75 D5): a PATCH can flip a stub row active (see the
  // BOUNDARY note below), so it is also an auto-import WRITE path — never let it
  // configure/reactivate auto-import on an org-root program campaign. Same
  // neutral 404 as the ownership miss (no enumeration oracle).
  if (isOrgRootBrandCampaign(campaign)) {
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

  // BOUNDARY (2026-07-11 alert-storm incident): the OAuth callback creates a
  // stub row (folderId: "", isActive: false) before a folder is picked (see
  // app/api/oauth/google-drive/callback/route.ts). This PATCH endpoint
  // intentionally accepts `{ isActive: true }` alone with no other field —
  // see lib/drive/demote-ultra-folders.ts's docblock for the reactivation
  // flow this enables — so without this guard a client (the "Resume" button
  // in app/posts/create/page.tsx is NOT gated on a folder being selected) can
  // flip that stub active with NO folder the worker could ever import from,
  // reproducing the corrupt production shape (folderId "", isActive true)
  // that fails closed every ~2 min poll and floods DRIVE_READY_FOLDER_MISSING
  // with a blank message. Compute the EFFECTIVE (post-merge) isActive +
  // folder columns and reject activation when there is no usable folder id at
  // all — mirrors the resolver's own "no import target" shape
  // (lib/drive/va-working-hours.ts's `folder-not-selected` skip reason).
  const effectiveIsActive =
    parsed.data.isActive !== undefined ? parsed.data.isActive : existing.isActive;
  const effectiveFolderId =
    parsed.data.folderId !== undefined ? parsed.data.folderId : existing.folderId;
  const effectiveRawFolderId =
    parsed.data.rawFolderId !== undefined ? parsed.data.rawFolderId : existing.rawFolderId;
  const effectiveReadyFolderId =
    parsed.data.readyFolderId !== undefined
      ? parsed.data.readyFolderId
      : existing.readyFolderId;
  const noUsableFolder =
    effectiveRawFolderId === null &&
    effectiveReadyFolderId === null &&
    effectiveFolderId.trim().length === 0;
  if (effectiveIsActive && noUsableFolder) {
    return NextResponse.json(
      {
        error:
          "Cannot activate auto-import: no Drive folder has been selected for this campaign yet. Set folderId (or readyFolderId) before activating.",
      },
      { status: 400 },
    );
  }

  // #SEC-1 (cross-tenant publish): a PATCH can REPOINT postToAccountIds. When it
  // does, every id must belong to the caller — otherwise this campaign's imported
  // videos would publish onto a foreign org's social account on the next poll.
  // Only validate when the field is present (partial update). Reject 422, no write.
  //
  // GHOST IDS (production bug 2026-07-29): postToAccountIds is an unconstrained
  // String[], so a hard-deleted ConnectedAccount leaves its id behind here. The
  // modal re-submits that id with no row to un-check, so EVERY save 422'd and
  // the user was locked out of their own folder settings. A ghost id cannot
  // publish anywhere, so it is pruned rather than rejected — which self-heals
  // the stored row on the next save. See lib/drive/post-to-account-ids.ts.
  if (parsed.data.postToAccountIds !== undefined) {
    const accountRows = await prisma.connectedAccount.findMany({
      where: { id: { in: parsed.data.postToAccountIds } },
      select: { id: true, userId: true },
    });
    const resolvedAccounts = resolvePostToAccountIds({
      submittedIds: parsed.data.postToAccountIds,
      existingRows: accountRows,
      callerUserId: userId!,
    });
    if (!resolvedAccounts.ok) {
      return NextResponse.json({ error: resolvedAccounts.error }, { status: 422 });
    }
    if (resolvedAccounts.prunedIds.length > 0) {
      console.warn(
        `[drive-watch PATCH ${id}] pruned ${resolvedAccounts.prunedIds.length} stale postToAccountIds (no ConnectedAccount row): ${resolvedAccounts.prunedIds.join(", ")}`,
      );
    }
    // Persist the PRUNED list, not the submitted one — otherwise the ghost is
    // written straight back and the folder stays broken.
    parsed.data.postToAccountIds = resolvedAccounts.accountIds;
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

  // R2 (raw-guard): reject a config whose EFFECTIVE (post-merge) READY folder
  // aliases the main or RAW folder. Merge the body over the STORED row first —
  // a PATCH that sets ONLY readyFolderId to the already-stored folderId is the
  // body-only-validation hole and must still be rejected.
  const patchAliasError = checkReadyFolderDistinct({
    folderId:
      parsed.data.folderId !== undefined ? parsed.data.folderId : existing.folderId,
    rawFolderId:
      parsed.data.rawFolderId !== undefined
        ? parsed.data.rawFolderId
        : existing.rawFolderId,
    readyFolderId:
      parsed.data.readyFolderId !== undefined
        ? parsed.data.readyFolderId
        : existing.readyFolderId,
  });
  if (patchAliasError) {
    return NextResponse.json(
      {
        error: "Drive folder validation failed",
        fieldErrors: { readyFolderId: patchAliasError },
      },
      { status: 422 },
    );
  }

  // #712: verify any newly-SET ULTRA folder id (string) against Drive before
  // writing. `null` means "clear the field" — nothing to verify. Fails open
  // with a warning when Drive is unavailable (see verifyDriveFolders).
  const patchChecks: DriveFolderCheck[] = [];
  if (typeof parsed.data.rawFolderId === "string") {
    patchChecks.push({ field: "rawFolderId", id: parsed.data.rawFolderId });
  }
  if (typeof parsed.data.readyFolderId === "string") {
    patchChecks.push({ field: "readyFolderId", id: parsed.data.readyFolderId });
  }
  // #SEC-4: verify a newly-set `folderId` when it will be the effective import
  // source after this patch — i.e. there is no READY id (explicit value if the
  // patch provides one, else the existing row's). READY (?? folderId) wins, so
  // folderId only needs verifying when READY is absent.
  const readyAfterPatch =
    parsed.data.readyFolderId !== undefined
      ? parsed.data.readyFolderId
      : existing.readyFolderId;
  if (typeof parsed.data.folderId === "string" && !readyAfterPatch) {
    patchChecks.push({ field: "folderId", id: parsed.data.folderId });
  }
  const verification = await verifyDriveFolders(existing.id, patchChecks);
  if (!verification.ok) {
    return NextResponse.json(
      { error: "Drive folder validation failed", fieldErrors: verification.fieldErrors },
      { status: 422 },
    );
  }

  // #SEC-5: guard the write against a mid-save credential swap (see the POST
  // handler for the full rationale). Only a real verified save is guarded.
  const patchCredentialGuard =
    verification.verified && typeof existing.driveRefreshToken === "string"
      ? { driveRefreshToken: existing.driveRefreshToken }
      : {};

  let updated;
  try {
    updated = await prisma.driveWatchFolder.update({
      where: { campaignId: id, ...patchCredentialGuard },
      data,
    });
  } catch (err) {
    if (isRecordNotFoundError(err)) {
      return NextResponse.json(
        { error: "Drive account changed during save, please retry" },
        { status: 409 },
      );
    }
    throw err;
  }

  const patchPayload = sanitizeWatchFolder(updated);
  return NextResponse.json(
    verification.warning
      ? { ...patchPayload, driveValidationWarning: verification.warning }
      : patchPayload,
  );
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
