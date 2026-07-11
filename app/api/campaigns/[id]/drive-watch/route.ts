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
import {
  getValidDriveAccessToken,
  DriveNotConnectedError,
} from "@/lib/drive/access-token";
import {
  getDriveFileMetadata,
  DRIVE_FOLDER_MIME,
} from "@/lib/drive/folder-metadata";
import { z } from "zod";

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** One Drive folder id to verify against Drive before it is persisted. */
interface DriveFolderCheck {
  readonly field: "folderId" | "rawFolderId" | "readyFolderId";
  readonly id: string;
}

type FolderFieldError = { readonly code: string; readonly message: string };

type DriveFolderVerification =
  | {
      readonly ok: true;
      readonly warning: string | null;
      // True ONLY when a real credential was resolved AND every checked id was
      // successfully resolved against Drive (no fail-open). The credential-swap
      // TOCTOU guard on the final write (#SEC-5) keys off this: a fail-open save
      // validated nothing, so there is no account-A-vs-account-B mismatch to
      // guard against.
      readonly verified: boolean;
    }
  | {
      readonly ok: false;
      readonly fieldErrors: Readonly<Record<string, FolderFieldError>>;
    };

/**
 * A DEFINITIVE Google Drive "permission denied" (HTTP 403). Structural check so
 * this route needn't import axios. A 403 means the connected Google account
 * genuinely cannot access the folder — it will NEVER be able to import from it —
 * so it is a TERMINAL validation error (like a 404), NOT a transient outage.
 * Every OTHER thrown status (401 token-expired, 5xx, network) stays fail-open.
 */
function isDrivePermissionDenied(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "response" in err &&
    (err as { response?: { status?: number } }).response?.status === 403
  );
}

/** Prisma "record not found" (P2025) — the credential-swap guard's 0-row miss. */
function isRecordNotFoundError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "P2025"
  );
}

/**
 * Save-time verification for the ULTRA rawFolderId/readyFolderId ids (#712 LOW).
 *
 * A typo'd id used to persist silently and only fail much later at poll time in
 * the worker. Here we resolve each provided id against Drive metadata and reject
 * anything that is not an accessible FOLDER.
 *
 * FAIL-OPEN ON THE SAVE (deliberate — documented so it is not mistaken for a
 * bug): an admin must NEVER be hard-blocked from saving config by a transient
 * Drive outage or a not-yet-connected Drive. So when the credential is missing
 * (`credentialFolderRowId` null, or Drive not connected) OR Drive itself is
 * unreachable (network / 5xx / 401), we return `ok:true` with a `warning` the
 * caller surfaces, and the save proceeds. A DEFINITIVE Drive answer —
 * 404 / trashed / non-folder mimeType / 403 permission-denied (#SEC-3) —
 * produces a hard per-field error (422).
 *
 * 403 IS TERMINAL, 401 IS NOT: a 403 means the connected Google account is not
 * allowed to see the folder (it will never import), so it is rejected like a
 * 404. A 401 (token expired) is a transient credential problem — it stays
 * fail-open, same as a 5xx / network error.
 *
 * `credentialFolderRowId` is the existing DriveWatchFolder row id that holds the
 * Google credentials (null when no row exists yet — Drive never connected).
 */
async function verifyDriveFolders(
  credentialFolderRowId: string | null,
  checks: readonly DriveFolderCheck[],
): Promise<DriveFolderVerification> {
  if (checks.length === 0) return { ok: true, warning: null, verified: false };

  if (!credentialFolderRowId) {
    return {
      ok: true,
      warning:
        "Drive folder ids were saved WITHOUT verification: Google Drive is not connected for this campaign yet.",
      verified: false,
    };
  }

  let accessToken: string;
  try {
    accessToken = await getValidDriveAccessToken(credentialFolderRowId);
  } catch (err) {
    // Missing credential or a failed refresh → fail open on the save.
    const reason =
      err instanceof DriveNotConnectedError
        ? "Google Drive is not connected"
        : "Google Drive is unavailable";
    return {
      ok: true,
      warning: `Drive folder ids were saved WITHOUT verification: ${reason}.`,
      verified: false,
    };
  }

  const fieldErrors: Record<string, FolderFieldError> = {};
  try {
    for (const { field, id } of checks) {
      let meta;
      try {
        meta = await getDriveFileMetadata(accessToken, id);
      } catch (err) {
        // #SEC-3: a DEFINITIVE 403 is a terminal field error (the account
        // cannot access this folder). Every OTHER throw (401 / 5xx / network)
        // is transient/ambiguous → rethrow to the outer fail-open catch.
        if (isDrivePermissionDenied(err)) {
          fieldErrors[field] = {
            code: "PERMISSION_DENIED",
            message:
              "Your connected Google account cannot access this Drive folder. Check that it is shared with the connected account.",
          };
          continue;
        }
        throw err;
      }
      if (!meta || meta.trashed) {
        fieldErrors[field] = {
          code: "NOT_FOUND",
          message: "No accessible Google Drive folder has this id.",
        };
      } else if (meta.mimeType !== DRIVE_FOLDER_MIME) {
        fieldErrors[field] = {
          code: "NOT_A_FOLDER",
          message: `This Drive id is a "${meta.mimeType}", not a folder.`,
        };
      }
    }
  } catch {
    // Transient Drive failure mid-check → fail open rather than half-block.
    return {
      ok: true,
      warning:
        "Drive folder ids were saved WITHOUT full verification: Google Drive is unavailable.",
      verified: false,
    };
  }

  if (Object.keys(fieldErrors).length > 0) return { ok: false, fieldErrors };
  return { ok: true, warning: null, verified: true };
}

/**
 * R2 (raw-guard write-time): the READY import folder must NEVER alias the main
 * (`folderId`) or RAW (`rawFolderId`) folder. Importing the main folder risks
 * publishing unedited footage, and the RAW inbox is the one folder the importer
 * must never touch. Validated on the EFFECTIVE post-merge values (see the POST
 * / PATCH handlers) so a PATCH that sets ONLY readyFolderId to the already-
 * stored folderId is still rejected — the body-only-validation hole. Returns a
 * field error to surface (422), or null when the config is safe.
 */
function checkReadyFolderDistinct(effective: {
  folderId: string;
  rawFolderId: string | null;
  readyFolderId: string | null;
}): FolderFieldError | null {
  const { folderId, rawFolderId, readyFolderId } = effective;
  if (readyFolderId === null) return null;
  if (readyFolderId === folderId) {
    return {
      code: "READY_ALIASES_MAIN",
      message:
        "The READY folder must be different from the main folder — importing from the main folder risks publishing unedited footage.",
    };
  }
  if (rawFolderId !== null && readyFolderId === rawFolderId) {
    return {
      code: "READY_ALIASES_RAW",
      message:
        "The READY folder must be different from the RAW folder — the RAW inbox holds unedited uploads that must never be imported.",
    };
  }
  return null;
}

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

// A folder DISPLAY NAME must not be blank/whitespace-only in practice — a
// name of "   " would pass a bare `z.string().min(1)` (length 1) while still
// rendering as an unidentifiable blank in the UI/alerts. Same charset is NOT
// pinned here (display names are never interpolated into a Drive query), only
// the "must contain a non-whitespace character" invariant.
const FOLDER_NAME = z
  .string()
  .min(1)
  .refine((s) => s.trim().length > 0, { message: "Folder name cannot be blank" });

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

  // #SEC-1 (cross-tenant publish): every id in postToAccountIds MUST belong to
  // the caller. Without this, a Pro user could POST another org's
  // connectedAccount id here; the drive-watch worker loads targets by id and
  // publishes this campaign's imported videos onto the FOREIGN social account.
  // Mirror the ownership check the normal post routes already enforce
  // (app/api/posts/[id]/route.ts) — reject with 422 and persist NOTHING.
  const ownedAccounts = await prisma.connectedAccount.findMany({
    where: { id: { in: postToAccountIds }, userId: userId! },
    select: { id: true },
  });
  if (ownedAccounts.length !== postToAccountIds.length) {
    return NextResponse.json(
      { error: "One or more accounts not found" },
      { status: 422 },
    );
  }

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
  if (parsed.data.postToAccountIds !== undefined) {
    const ids = parsed.data.postToAccountIds;
    const ownedAccounts = await prisma.connectedAccount.findMany({
      where: { id: { in: ids }, userId: userId! },
      select: { id: true },
    });
    if (ownedAccounts.length !== ids.length) {
      return NextResponse.json(
        { error: "One or more accounts not found" },
        { status: 422 },
      );
    }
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
