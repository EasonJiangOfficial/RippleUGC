import { DRIVE_FOLDER_ROLLOUT_MESSAGE, isDriveFolderRolloutRefusal } from "@/lib/drive/folder-rollout";
import { deleteWatchFolderInTx } from "@/lib/drive/folder-queue";
/**
 * GET    /api/campaigns/[id]/drive-watch — get watch folder config (or null)
 * POST   /api/campaigns/[id]/drive-watch — link a Drive folder to this campaign
 * PATCH  /api/campaigns/[id]/drive-watch — update settings
 * DELETE /api/campaigns/[id]/drive-watch — unlink folder, stop watching
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { requireSoftwareFeatureUser } from "@/lib/plan";
import { resolveActingUserId } from "@/lib/community";
import {
  sessionControlsCampaign,
  connectedAccountScopeWhere,
} from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";
import {
  isOrgRootBrandCampaign,
  plannableCampaignWhere,
} from "@/lib/campaigns/creator-scope";
import {
  verifyDriveFolders,
  checkReadyFolderDistinct,
  isRecordNotFoundError,
  DRIVE_FOLDER_ID,
  FOLDER_NAME,
  type DriveFolderCheck,
} from "@/lib/drive/watch-folder-validation";
import {
  resolvePostToAccountIds,
  type ResolvedPostToAccountIds,
} from "@/lib/drive/post-to-account-ids";
import { sameRailWhere } from "@/lib/connected-account/rails";
import { stampPremiumRail } from "@/lib/plan/publish-routing";
import { CAMPAIGN_FULFILMENT } from "@/lib/plan/boosted-campaigns";
import {
  DRIVE_WINDOW_DEFAULT_END_HOUR,
  DRIVE_WINDOW_DEFAULT_START_HOUR,
  driveWindowError,
} from "@/lib/drive/post-window";
import {
  DRIVE_CAPTION_MAX_LENGTH,
  DRIVE_CAPTION_MODE_CUSTOM,
  DRIVE_CAPTION_MODE_FILENAME,
  driveCustomCaptionSaveError,
  normalizeDriveCaptionMode,
} from "@/lib/drive/auto-caption";
import { z } from "zod";
import type { DriveWatchFolder, Prisma } from "@prisma/client";
import { manualTikTokSettingsSchema as tikTokSettingsSchema } from "@/lib/swello/tiktok-sound-settings";
import { driveTikTokFields, driveInstagramFields, DriveSwelloSettingsRefusal, refuseBoostedNativeTikTok, validateDriveSwelloSettingsInTx } from "@/lib/swello/drive-settings";
import { hasExplicitSwelloIntent, instagramSettingsSchema, usesSwelloInstagram } from "@/lib/swello/instagram-settings";

/**
 * ⛔ BOOSTED POSTING HAS ENDED (owner 2026-10-21, verbatim): "turn off boosted
 * posting across the board for everyone, swello is disconinuiign services".
 * The folder's rail choice and its Swello-only TikTok / Instagram settings are
 * stripped, never saved, so no folder can regain Swello intent. Native TikTok
 * settings and native Instagram Trial Reels still save as before.
 */
function stripRetiredSwelloChoices(data: {
  premiumRail?: boolean | null;
  tiktokSettings?: unknown;
  instagramSettings?: unknown;
}): void {
  data.premiumRail = undefined;
  const tiktok = data.tiktokSettings as { mode?: unknown } | undefined;
  if (tiktok?.mode === "SWELLO_ACCOUNT_DEFAULTS") data.tiktokSettings = undefined;
  if (usesSwelloInstagram(data.instagramSettings)) data.instagramSettings = undefined;
}

async function withDriveConsentValidation<T>(existing: DriveWatchFolder | null, userId: string, campaign: { id: string; fulfilment: string }, data: Record<string, unknown>, write: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  const campaignId = campaign.id;
  // Both saves pass here, including the legacy fast path below.
  await refuseBoostedNativeTikTok(prisma, { campaignBoosted: campaignIsBoosted(campaign), existing, data });
  // The legacy fast path's UPDATE also compares the observed consent marker.
  // A concurrent grant must not let this stale snapshot repoint its consent.
  if (!hasExplicitSwelloIntent(existing ?? {}) && !hasExplicitSwelloIntent(data)) return write(prisma);
  return prisma.$transaction(async tx => {
    await validateDriveSwelloSettingsInTx(tx, { existing, userId, campaignId, data });
    return write(tx);
  });
}

function driveConsentRefusal(error: DriveSwelloSettingsRefusal) {
  return NextResponse.json({ error: error.message, code: "SWELLO_TIKTOK_DEFAULTS_REFUSED" }, { status: 409 });
}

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

// The POST door (link a watch folder) is an auto-import WRITE path, so it reads
// the SAME row set the creator's UGC Deal pickers are built from —
// `plannableCampaignWhere` (lib/campaigns/creator-scope.ts), paired with the
// org-root guard at the call site. That gets two exclusions the hand-written
// filter here used to miss:
//   - archivedAt: null — an archived campaign is excluded from the plan count,
//     so auto-importing into it would bypass the plan limit.
//   - isMaster: false — an admin-owned group TEMPLATE is a row no creator
//     surface ever offers, so no door may accept it either.
// GET/PATCH/DELETE keep the plain ownership check so a downgraded user can
// still inspect and tear down a watch folder on an archived campaign.
async function verifyActiveCampaignOwnership(
  campaignId: string,
  userId: string,
) {
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, ...plannableCampaignWhere(userId) },
  });
  return campaign;
}

/**
 * ⛳ THE MONEY GUARD: RESOLVE `postToAccountIds` AGAINST THE FOLDER'S RAIL.
 *
 * Both doors call this instead of their own `findMany` + resolve pair, because
 * a guard that lives in one of two doors is not a guard.
 *
 * ═══ WHAT WAS WRONG (owner ask, 2026-08-31) ═══════════════════════════════
 * `postToAccountIds` was checked for OWNERSHIP and nothing else, while the
 * folder's rail decides what the import COSTS: `lib/scheduling/hooks.ts` bills
 * `PREMIUM_POST_CREDITS * targetCount` for a boosted row. A boosted folder
 * carrying the creator's own API accounts therefore billed the partner rate,
 * per platform, for destinations the partner cannot post to — a charge with no
 * delivery behind it. Nothing in the stack caught it: the rails are told apart
 * by `accessToken`, and neither `resolvePostToAccountIds` nor
 * `buildDriveTargetSeeds` had a rail concept at all.
 *
 * ⚠️ IT IS DORMANT, NOT ABSENT. `resolvePublishDestination` couples charge to
 * destination through `premiumRailAvailable`, so with the handoff Sheet
 * unconfigured — every environment as of today — the routing downgrades to
 * `AUTO_PUBLISH` and nothing is billed. Configuring the Sheet arms it. This is
 * therefore the FIRST fix of this batch and not the last.
 *
 * ═══ WHY TWO QUERIES ══════════════════════════════════════════════════════
 * They answer two different questions and one cannot stand in for the other.
 * The first is unfiltered because `resolvePostToAccountIds` must tell a FOREIGN
 * row (exists, someone else's → reject) from a GHOST id (no row → prune), and a
 * filtered query collapses both into "absent". The second asks Postgres the
 * RAIL question with `sameRailWhere`, the only safe way to ask it: `accessToken`
 * is the rail predicate and it may be FILTERED on but never projected, so the
 * rail can be proven without the column ever reaching this process.
 */
async function resolveRailCheckedAccountIds({
  submittedIds,
  callerUserId,
  boosted,
  campaignId,
}: {
  campaignId: string;
  submittedIds: readonly string[];
  callerUserId: string;
  /** The folder's EFFECTIVE rail after this write — `stampPremiumRail`'s answer. */
  boosted: boolean;
}): Promise<ResolvedPostToAccountIds> {
  const ids = [...submittedIds];
  const [existingRows, sameRailRows] = await Promise.all([
    prisma.connectedAccount.findMany({
      where: { id: { in: ids } },
      select: { id: true, userId: true },
    }),
    prisma.connectedAccount.findMany({
      // `sameRailWhere(apiRail)` — the boosted rail is the token-LESS one, so
      // the API-rail flag is the negation of the boosted flag.
      where: { id: { in: ids }, campaignId, ...sameRailWhere(!boosted) },
      select: { id: true },
    }),
  ]);
  return resolvePostToAccountIds({
    submittedIds: ids,
    existingRows,
    callerUserId,
    sameRailIds: new Set(sameRailRows.map((r) => r.id)),
    rail: boosted ? "BOOSTED" : "NORMAL",
  });
}

/** `Campaign.fulfilment === BOOSTED` — the same test the worker stamps with. */
function campaignIsBoosted(campaign: { fulfilment: string }): boolean {
  return campaign.fulfilment === CAMPAIGN_FULFILMENT.BOOSTED;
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
  /** ⛳ LIVE AGAIN (owner, 2026-08-31) — see `createSchema` below. */
  premiumRail: boolean | null;
  postWindowStartHour: number | null;
  postWindowEndHour: number | null;
  postToAccountIds: string[];
  driveTokenExpiry: Date | null;
  // Per-platform defaults
  youtubePrivacy: string | null;
  youtubeCategoryId: string | null;
  youtubeMadeForKids: boolean | null;
  tiktokPrivacyLevel: string | null;
  swelloUseAccountDefaults?: boolean | null;
  tiktokSoundUrl?: string | null;
  igFacebookCrosspost?: boolean | null;
  swelloTrialReel?: boolean | null;
  tiktokAllowComment: boolean;
  tiktokAllowDuet: boolean;
  tiktokAllowStitch: boolean;
  tiktokIsBrandOrganic: boolean;
  tiktokIsBrandedContent: boolean;
  igTrialReelType: string | null;
  captionMode?: string | null;
  customCaption?: string | null;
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
    premiumRail: wf.premiumRail,
    postWindowStartHour: wf.postWindowStartHour,
    postWindowEndHour: wf.postWindowEndHour,
    postToAccountIds: wf.postToAccountIds,
    driveConnected: !!wf.driveTokenExpiry,
    // Per-platform defaults (returned to the UI so it can pre-fill settings)
    youtubePrivacy: wf.youtubePrivacy,
    youtubeCategoryId: wf.youtubeCategoryId,
    youtubeMadeForKids: wf.youtubeMadeForKids,
    tiktokPrivacyLevel: wf.tiktokPrivacyLevel,
    swelloUseAccountDefaults: wf.swelloUseAccountDefaults ?? null,
    tiktokSoundUrl: wf.tiktokSoundUrl ?? null,
    igFacebookCrosspost: wf.igFacebookCrosspost ?? null,
    swelloTrialReel: wf.swelloTrialReel ?? null,
    tiktokAllowComment: wf.tiktokAllowComment,
    tiktokAllowDuet: wf.tiktokAllowDuet,
    tiktokAllowStitch: wf.tiktokAllowStitch,
    tiktokIsBrandOrganic: wf.tiktokIsBrandOrganic,
    tiktokIsBrandedContent: wf.tiktokIsBrandedContent,
    igTrialReelType: wf.igTrialReelType,
    captionMode: normalizeDriveCaptionMode(wf.captionMode),
    customCaption: wf.customCaption ?? null,
    createdAt: wf.createdAt,
    updatedAt: wf.updatedAt,
  };
}

/** An omitted selector is safe only for a single-folder deal. Never pick a sibling. */
async function selectedWatchFolder(req: NextRequest, campaignId: string, userId: string) {
  const watchFolderId = new URL(req.url).searchParams.get("watchFolderId");
  const folders = await prisma.driveWatchFolder.findMany({
    where: { campaignId, userId, ...(watchFolderId ? { id: watchFolderId } : {}) },
    orderBy: { id: "asc" },
    take: 2,
  });
  if (folders.length > 1) return { error: NextResponse.json({ error: "Choose a Drive folder", code: "DRIVE_FOLDER_REQUIRED" }, { status: 409 }), folder: null };
  if (watchFolderId && !folders.length) return { error: NextResponse.json({ error: "Drive folder not found" }, { status: 404 }), folder: null };
  return { error: null, folder: folders[0] ?? null };
}

// ─── GET ──────────────────────────────────────────────────────────────────────

export async function GET(
  req: NextRequest,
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
    return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
  }

  // Impersonation scope (TENANT-BOUND): a leader "viewing as" member M must not
  // read the Drive folder ids/names, target account ids, or scheduling config of
  // a campaign owned by ANOTHER brand M belongs to. Admit iff the campaign's
  // owning org === the bound org (`scopeOrgId`) — same 404 as the ownership miss
  // (no enumeration oracle). No-op off-impersonation → self-access byte-identical.
  if (
    impersonating &&
    !(await sessionControlsCampaign(scopeOrgId!, campaign))
  ) {
    return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
  }

  if (new URL(req.url).searchParams.get("list") === "1") {
    const folders = await prisma.driveWatchFolder.findMany({ where: { campaignId: id, userId: userId! }, select: { id: true, folderName: true, isActive: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    return NextResponse.json(folders);
  }
  const selection = await selectedWatchFolder(req, id, userId!);
  if (selection.error) return selection.error;
  const watchFolder = selection.folder;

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
    const accountScopeWhere = await connectedAccountScopeWhere(
      scopeOrgId!,
      userId!,
    );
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
  tiktokSettings: tikTokSettingsSchema.optional(),
  instagramSettings: instagramSettingsSchema.optional(),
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

const captionSettingsSchema = z.object({
  captionMode: z
    .enum([DRIVE_CAPTION_MODE_FILENAME, DRIVE_CAPTION_MODE_CUSTOM])
    .optional(),
  customCaption: z.string().max(DRIVE_CAPTION_MAX_LENGTH).nullable().optional(),
});

// DRIVE_FOLDER_ID (Drive `q=` charset pin) and FOLDER_NAME (blank-name guard)
// are imported from lib/drive/watch-folder-validation.ts — see the top-of-file
// import. Shared with the editor/admin route so both enforce the same pins.

const createSchema = z
  .object({
    folderId: DRIVE_FOLDER_ID,
    folderName: FOLDER_NAME,
    // ULTRA two-folder flow — optional so the classic single-folder setup is
    // untouched. Ids share the folderId charset pin (Drive `q=` query safety).
    rawFolderId: DRIVE_FOLDER_ID.optional(),
    rawFolderName: z.string().min(1).optional(),
    readyFolderId: DRIVE_FOLDER_ID.optional(),
    readyFolderName: z.string().min(1).optional(),
    scheduleInterval: z.number().int().positive().optional(),
    scheduleStartTime: z
      .string()
      .regex(/^\d{2}:\d{2}$/)
      .optional(),
    customTimes: z.array(z.string()).optional(),
    timezone: timezoneField.optional(),
    postToAccountIds: z.array(z.string()).min(1),
    autoApprove: z.boolean().optional(),
    /**
     * ⛳ THE FOLDER'S RAIL — LIVE AGAIN (owner, 2026-08-31, verbatim: *"For every
     * campaign, for Boosted campaigns on the Google Drive thing, the user should
     * be able to select if they want it normally posted or Boosted"*).
     *
     * The column, its migration and the worker's `stampPremiumRail(campaignBoosted,
     * folder.premiumRail)` call have existed since 2026-08-18. The field was
     * missing from THIS schema and nothing else, so every save dropped it, the
     * column stayed NULL forever, and `stampPremiumRail(true, null)` meant a
     * boosted deal could never opt a folder out. Adding it here is the whole fix.
     *
     * NULLABLE, matching the column: null = never chose = follow the campaign.
     */
    premiumRail: z.boolean().nullable().optional(),
    /** Daily posting window, wall clock in the folder's `timezone`. */
    postWindowStartHour: z.number().int().min(0).max(23).nullable().optional(),
    postWindowEndHour: z.number().int().min(0).max(23).nullable().optional(),
  })
  .merge(youtubeDefaultsSchema)
  .merge(tiktokDefaultsSchema)
  .merge(instagramDefaultsSchema)
  .merge(captionSettingsSchema);

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  // Linking a Drive watch folder activates Pro-only Google Drive auto-import.
  // The UI greys this section out for Free users; this is the real server gate.
  // GET (read config) + DELETE (stop watching) stay session-only so a
  // downgraded user can still inspect and remove an existing watch folder.
  const { userId, error } = await requireSoftwareFeatureUser();
  if (error) return error;

  const { id } = await params;

  const campaign = await verifyActiveCampaignOwnership(id, userId!);
  if (!campaign) {
    return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
  }

  // Dual-account F1 (task #75 D5): linking a Drive watch folder wires RECURRING
  // auto-import into this campaign. It must never target a brand org's ROOT
  // program campaign (userId === brandId) — every auto-imported post would mint
  // a self-payment pay-cycle entry (creatorId === brandId). The ownership check
  // above still matches that row for an isCreatorEnabled brand owner, so guard
  // here and return the SAME neutral 404 (no enumeration oracle).
  if (isOrgRootBrandCampaign(campaign)) {
    return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
  }

  const body = await req.json();
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid input", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  stripRetiredSwelloChoices(parsed.data);

  const captionSaveError = driveCustomCaptionSaveError(
    parsed.data.captionMode,
    parsed.data.customCaption,
  );
  if (captionSaveError) {
    return NextResponse.json(
      { error: captionSaveError, code: "invalid_input" },
      { status: 400 },
    );
  }

  // An inverted posting window is TOLD, not silently reset — see driveWindowError.
  const windowSaveError = driveWindowError(
    parsed.data.postWindowStartHour,
    parsed.data.postWindowEndHour,
  );
  if (windowSaveError) {
    return NextResponse.json(
      { error: windowSaveError, code: "invalid_input" },
      { status: 400 },
    );
  }

  const {
    folderId,
    folderName,
    scheduleInterval,
    scheduleStartTime,
    customTimes,
    timezone,
    rawFolderId,
    rawFolderName,
    readyFolderId,
    readyFolderName,
    postToAccountIds: submittedPostToAccountIds,
    autoApprove,
    youtubePrivacy,
    youtubeCategoryId,
    youtubeMadeForKids,
    tiktokPrivacyLevel,
    tiktokAllowComment,
    tiktokAllowDuet,
    tiktokAllowStitch,
    tiktokIsBrandOrganic,
    tiktokIsBrandedContent,
    igTrialReelType,
    captionMode,
    customCaption,
    premiumRail,
    postWindowStartHour,
    postWindowEndHour,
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
  //
  // …AND for the rail, which decides what the import costs. See
  // `resolveRailCheckedAccountIds`.
  const resolvedAccounts = await resolveRailCheckedAccountIds({
    submittedIds: submittedPostToAccountIds,
    campaignId: id,
    callerUserId: userId!,
    boosted: stampPremiumRail(campaignIsBoosted(campaign), premiumRail),
  });
  if (!resolvedAccounts.ok) {
    return NextResponse.json(
      { error: resolvedAccounts.error },
      { status: 422 },
    );
  }
  if (resolvedAccounts.prunedIds.length > 0) {
    console.warn(
      `[drive-watch POST ${id}] pruned ${resolvedAccounts.prunedIds.length} stale postToAccountIds (no ConnectedAccount row): ${resolvedAccounts.prunedIds.join(", ")}`,
    );
  }
  const postToAccountIds = resolvedAccounts.accountIds;

  // Build the per-platform defaults object (only include if provided)
  let consentFields;
  try { consentFields = { ...driveTikTokFields(parsed.data), ...driveInstagramFields(parsed.data) }; }
  catch (error) { if (error instanceof DriveSwelloSettingsRefusal) return driveConsentRefusal(error); throw error; }
  const platformDefaults = {
    ...consentFields,
    ...(timezone !== undefined ? { timezone } : {}),
    ...(premiumRail !== undefined ? { premiumRail } : {}),
    ...(postWindowStartHour !== undefined ? { postWindowStartHour } : {}),
    ...(postWindowEndHour !== undefined ? { postWindowEndHour } : {}),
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
    ...(captionMode !== undefined ? { captionMode } : {}),
    ...(customCaption !== undefined
      ? { customCaption: customCaption === null ? null : customCaption.trim() }
      : {}),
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
  const selection = await selectedWatchFolder(req, id, userId!);
  if (selection.error) return selection.error;
  const existing = selection.folder;

  // R2 (raw-guard): reject a config whose EFFECTIVE (post-merge) READY folder
  // aliases the main or RAW folder — that would auto-import unedited footage.
  // POST always overwrites folderId; rawFolderId/readyFolderId are additive on
  // update, so they fall back to the existing row when this body omits them.
  const postAliasError = checkReadyFolderDistinct({
    folderId,
    rawFolderId:
      rawFolderId !== undefined ? rawFolderId : (existing?.rawFolderId ?? null),
    readyFolderId:
      readyFolderId !== undefined
        ? readyFolderId
        : (existing?.readyFolderId ?? null),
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
  if (rawFolderId !== undefined)
    postChecks.push({ field: "rawFolderId", id: rawFolderId });
  if (readyFolderId !== undefined)
    postChecks.push({ field: "readyFolderId", id: readyFolderId });
  // #SEC-4: the worker imports from `readyFolderId ?? folderId`, so when READY
  // is not set the legacy `folderId` IS the effective import source and must be
  // verified too. Previously it got only charset validation, so a nonexistent
  // id — or a FILE id — saved cleanly and only failed at poll time.
  if (readyFolderId === undefined)
    postChecks.push({ field: "folderId", id: folderId });
  const verification = await verifyDriveFolders(
    existing?.id ?? null,
    postChecks,
  );
  if (!verification.ok) {
    return NextResponse.json(
      {
        error: "Drive folder validation failed",
        fieldErrors: verification.fieldErrors,
      },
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
    existing &&
    verification.verified &&
    typeof existing.driveRefreshToken === "string"
      ? { driveRefreshToken: existing.driveRefreshToken }
      : {};

  let watchFolder;
  if (existing) {
    try {
      watchFolder = await withDriveConsentValidation(existing, userId!, campaign, { ...platformDefaults, ...ultraFolderFields, folderId, postToAccountIds }, tx => tx.driveWatchFolder.update({
        where: { id: existing.id, campaignId: id, swelloUseAccountDefaults: existing.swelloUseAccountDefaults ?? null, igFacebookCrosspost: existing.igFacebookCrosspost ?? null, swelloTrialReel: existing.swelloTrialReel ?? null, tiktokSoundUrl: existing.tiktokSoundUrl ?? null, ...postCredentialGuard },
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
      }));
    } catch (err) {
      if (err instanceof DriveSwelloSettingsRefusal) return driveConsentRefusal(err);
      if (isRecordNotFoundError(err)) {
        return NextResponse.json(
          { error: "Drive account changed during save, please retry" },
          { status: 409 },
        );
      }
      throw err;
    }
  } else {
    try {
    watchFolder = await withDriveConsentValidation(null, userId!, campaign, { ...platformDefaults, postToAccountIds }, tx => tx.driveWatchFolder.create({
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
    }));
    } catch (error) {
      if (isDriveFolderRolloutRefusal(error)) return NextResponse.json({ error: DRIVE_FOLDER_ROLLOUT_MESSAGE, code: "DRIVE_FOLDER_ROLLOUT_PENDING" }, { status: 409 });
      if (error instanceof DriveSwelloSettingsRefusal) return driveConsentRefusal(error); throw error;
    }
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
  tiktokSettings: tikTokSettingsSchema.optional(),
  instagramSettings: instagramSettingsSchema.optional(),
  folderId: DRIVE_FOLDER_ID.optional(),
  folderName: FOLDER_NAME.optional(),
  // ULTRA two-folder flow (null clears → back to single-folder behavior).
  // Flows through the generic `value !== undefined` loop below.
  rawFolderId: DRIVE_FOLDER_ID.nullable().optional(),
  rawFolderName: z.string().min(1).nullable().optional(),
  readyFolderId: DRIVE_FOLDER_ID.nullable().optional(),
  readyFolderName: z.string().min(1).nullable().optional(),
  scheduleInterval: z.number().int().positive().nullable().optional(),
  scheduleStartTime: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .nullable()
    .optional(),
  customTimes: z.array(z.string()).nullable().optional(),
  timezone: timezoneField.nullable().optional(),
  postToAccountIds: z.array(z.string()).min(1).optional(),
  autoApprove: z.boolean().optional(),
  isActive: z.boolean().optional(),
  /**
   * ⛳ THE FOLDER'S RAIL — LIVE AGAIN (owner, 2026-08-31, verbatim: *"For every
   * campaign, for Boosted campaigns on the Google Drive thing, the user should
   * be able to select if they want it normally posted or Boosted"*).
   *
   * The column, its migration and the worker's `stampPremiumRail(campaignBoosted,
   * folder.premiumRail)` call have existed since 2026-08-18. The field was
   * missing from THIS schema and nothing else, so every save dropped it, the
   * column stayed NULL forever, and `stampPremiumRail(true, null)` meant a
   * boosted deal could never opt a folder out. Adding it here is the whole fix.
   *
   * NULLABLE, matching the column: null = never chose = follow the campaign.
   */
  premiumRail: z.boolean().nullable().optional(),
  /** Daily posting window, wall clock in the folder's `timezone`. */
  postWindowStartHour: z.number().int().min(0).max(23).nullable().optional(),
  postWindowEndHour: z.number().int().min(0).max(23).nullable().optional(),

  // Per-platform defaults (nullable means "clear the value")
  youtubePrivacy: z
    .enum(["public", "unlisted", "private"])
    .nullable()
    .optional(),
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
  captionMode: z
    .enum([DRIVE_CAPTION_MODE_FILENAME, DRIVE_CAPTION_MODE_CUSTOM])
    .optional(),
  customCaption: z.string().max(DRIVE_CAPTION_MAX_LENGTH).nullable().optional(),
});

// ─── PATCH refusal vocabulary + logging ───────────────────────────────────────
//
// PRODUCTION BUG (2026-08): a user pressed "Resume" on the Drive auto-post
// toggle and got a red "Failed to update status." with nothing else — no code,
// no reason, no log line. PATCH has TEN distinct refusal paths and every one of
// them was indistinguishable from the next, from the outside AND from the
// server's logs. The client half of that is fixed in
// components/posts/DriveAutoPostSettings.tsx; this half makes the SERVER say
// which path fired.
//
// Two separate vocabularies, on purpose:
//
//   `code` (in the RESPONSE body) is the coarse, client-safe tag. The two 404s
//   — "you don't own this campaign" and "this is an org-root program campaign"
//   — MUST share one code and one message: the whole point of the neutral 404
//   is that it is not an enumeration oracle, and a differing `code` would hand
//   the oracle straight back. Precedent for the field itself:
//   lib/community/mutation-guard.ts's `read_only_session`.
//
//   `reason` (in the SERVER LOG only) is the precise one. It may distinguish
//   what the response deliberately does not, because it never leaves the server.
const PATCH_REFUSAL_CODES = {
  campaignNotFound: "campaign_not_found",
  watchFolderMissing: "watch_folder_missing",
  invalidInput: "invalid_input",
  folderNotSelected: "folder_not_selected",
  postTargetsRejected: "post_targets_rejected",
  driveFolderInvalid: "drive_folder_invalid",
  credentialsChanged: "drive_credentials_changed",
} as const;

type PatchRefusalCode =
  (typeof PATCH_REFUSAL_CODES)[keyof typeof PATCH_REFUSAL_CODES];

/**
 * Log a PATCH refusal and build its response in one call, so a new refusal
 * path cannot be added silently: the response and the log line come from the
 * same statement.
 *
 * `reason` is the server-only precise tag; `body` is returned verbatim with
 * `code` merged in. Field NAMES from the submitted body are logged (never
 * values) — "fields=isActive" is what identifies the pause/resume toggle among
 * every other caller of this endpoint, and it leaks nothing.
 */
function refusePatch(args: {
  campaignId: string;
  userId: string | null;
  status: number;
  code: PatchRefusalCode;
  reason: string;
  body: Record<string, unknown>;
  fields?: readonly string[];
  extra?: string;
}): NextResponse {
  const fields =
    args.fields && args.fields.length > 0 ? args.fields.join(",") : "none";
  console.warn(
    `[drive-watch PATCH ${args.campaignId}] refused reason=${args.reason} ` +
      `code=${args.code} status=${args.status} user=${args.userId ?? "unknown"} ` +
      `fields=${fields}${args.extra ? ` ${args.extra}` : ""}`,
  );
  return NextResponse.json(
    { ...args.body, code: args.code },
    { status: args.status },
  );
}

/** Body keys the caller actually sent — the log's "which UI called me" signal. */
function submittedFieldNames(body: unknown): readonly string[] {
  if (typeof body !== "object" || body === null) return [];
  return Object.keys(body as Record<string, unknown>);
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  // Updating watch-folder settings (schedule, isActive, post targets) is
  // Pro-only Drive auto-import config — same gate as POST. Pro-check runs
  // before body parse / mutation. DELETE stays session-only so a downgraded
  // user can still tear the folder down.
  const { userId, error } = await requireSoftwareFeatureUser();
  if (error) {
    // The plan gate builds its own response (403 "This is a Pro feature." /
    // 401 / 404 "User not found"), so there is nothing to merge a code into —
    // but it is the single most likely reason a "Resume" press dies, and it
    // used to leave NO trace at all. Log it with the same shape as the rest.
    const { id: gatedId } = await params;
    console.warn(
      `[drive-watch PATCH ${gatedId}] refused reason=plan_gate ` +
        `code=none status=${error.status} user=unknown fields=none`,
    );
    return error;
  }

  const { id } = await params;

  const campaign = await verifyCampaignOwnership(id, userId!);
  if (!campaign) {
    return refusePatch({
      campaignId: id,
      userId,
      status: 404,
      code: PATCH_REFUSAL_CODES.campaignNotFound,
      reason: "ownership_miss",
      body: { error: "UGC Deal not found" },
    });
  }

  // Dual-account F1 (task #75 D5): a PATCH can flip a stub row active (see the
  // BOUNDARY note below), so it is also an auto-import WRITE path — never let it
  // configure/reactivate auto-import on an org-root program campaign. Same
  // neutral 404 as the ownership miss (no enumeration oracle) — including the
  // `code`, which is why the two branches differ only in the server-only
  // `reason`.
  if (isOrgRootBrandCampaign(campaign)) {
    return refusePatch({
      campaignId: id,
      userId,
      status: 404,
      code: PATCH_REFUSAL_CODES.campaignNotFound,
      reason: "org_root_campaign",
      body: { error: "UGC Deal not found" },
    });
  }

  const selection = await selectedWatchFolder(req, id, userId!);
  if (selection.error) return selection.error;
  const existing = selection.folder;
  if (!existing) {
    return refusePatch({
      campaignId: id,
      userId,
      status: 404,
      code: PATCH_REFUSAL_CODES.watchFolderMissing,
      reason: "no_watch_folder_row",
      body: { error: "No Drive watch folder configured for this UGC deal" },
    });
  }

  const body = await req.json();
  const submittedFields = submittedFieldNames(body);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return refusePatch({
      campaignId: id,
      userId,
      status: 400,
      code: PATCH_REFUSAL_CODES.invalidInput,
      reason: "schema_rejected",
      body: { error: "Invalid input", details: parsed.error.flatten() },
      fields: submittedFields,
      extra: `rejected=${Object.keys(parsed.error.flatten().fieldErrors).join(",") || "form"}`,
    });
  }
  stripRetiredSwelloChoices(parsed.data);

  if (
    parsed.data.captionMode !== undefined ||
    parsed.data.customCaption !== undefined
  ) {
    const captionSaveError = driveCustomCaptionSaveError(
      parsed.data.captionMode ?? existing.captionMode,
      parsed.data.customCaption !== undefined
        ? parsed.data.customCaption
        : existing.customCaption,
    );
    if (captionSaveError) {
      return refusePatch({
        campaignId: id,
        userId,
        status: 400,
        code: PATCH_REFUSAL_CODES.invalidInput,
        reason: "empty_custom_caption",
        body: { error: captionSaveError },
        fields: submittedFields,
      });
    }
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
    parsed.data.isActive !== undefined
      ? parsed.data.isActive
      : existing.isActive;
  const effectiveFolderId =
    parsed.data.folderId !== undefined
      ? parsed.data.folderId
      : existing.folderId;
  const effectiveRawFolderId =
    parsed.data.rawFolderId !== undefined
      ? parsed.data.rawFolderId
      : existing.rawFolderId;
  const effectiveReadyFolderId =
    parsed.data.readyFolderId !== undefined
      ? parsed.data.readyFolderId
      : existing.readyFolderId;
  const noUsableFolder =
    effectiveRawFolderId === null &&
    effectiveReadyFolderId === null &&
    effectiveFolderId.trim().length === 0;
  if (effectiveIsActive && noUsableFolder) {
    // THE 2026-08 "Failed to update status." CAUSE, most likely. The UI renders
    // Resume off `driveWatch` alone and never checked whether the SAVED row has
    // a folder, so a freshly-OAuth'd stub row (folderId "") — or a folder picked
    // in the picker but never saved — offered a button that could only ever land
    // here. The client now mirrors this exact predicate and disables Resume;
    // this log line is how we confirm it if it ever fires again anyway.
    return refusePatch({
      campaignId: id,
      userId,
      status: 400,
      code: PATCH_REFUSAL_CODES.folderNotSelected,
      reason: "activate_without_folder",
      body: {
        error:
          "Cannot activate auto-import: no Drive folder has been selected for this UGC deal yet. Set folderId (or readyFolderId) before activating.",
      },
      fields: submittedFields,
      extra: `storedFolderId=${JSON.stringify(existing.folderId)} storedRaw=${existing.rawFolderId === null ? "null" : "set"} storedReady=${existing.readyFolderId === null ? "null" : "set"}`,
    });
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
  //
  // An inverted posting window is TOLD, not silently reset — see driveWindowError.
  // A patch that sets only ONE end is checked against the stored other end, so a
  // one-field save cannot sneak past a check the two-field save would fail.
  const patchWindowError = driveWindowError(
    parsed.data.postWindowStartHour !== undefined
      ? parsed.data.postWindowStartHour
      : existing.postWindowStartHour,
    parsed.data.postWindowEndHour !== undefined
      ? parsed.data.postWindowEndHour
      : existing.postWindowEndHour,
  );
  if (patchWindowError) {
    return refusePatch({
      campaignId: id,
      userId,
      status: 400,
      code: PATCH_REFUSAL_CODES.invalidInput,
      reason: "inverted_post_window",
      body: { error: patchWindowError },
      fields: submittedFields,
    });
  }

  // ⛳ A BARE RAIL FLIP IS A RE-POINT TOO. `{ premiumRail: false }` on its own
  // changes nothing about `postToAccountIds` and everything about what they
  // mean: the STORED ids are now on the wrong side of the money boundary, and
  // the next poll would bill the partner rate for the creator's own accounts.
  // So the guard runs whenever EITHER field is in the body, against the ids
  // that will be in force afterwards.
  if (
    parsed.data.postToAccountIds !== undefined ||
    parsed.data.premiumRail !== undefined
  ) {
    const idsAfterPatch =
      parsed.data.postToAccountIds ?? existing.postToAccountIds;
    // A bare rail flip on a folder with NO stored targets has nothing to
    // re-check, and running the resolver on an empty list would refuse the flip
    // with "none of the selected accounts are still connected" — a refusal about
    // a selection the caller never made. Only a real list is validated.
    if (idsAfterPatch.length > 0) {
      //
      // …AND for the RAIL, which decides what each import costs. The rail read
      // here is the one this patch LEAVES BEHIND: the body's value when the patch
      // sets it, otherwise the stored one — so flipping the toggle and re-pointing
      // the accounts in the same save is checked against the rail that will
      // actually be in force, not the one being replaced.
      const resolvedAccounts = await resolveRailCheckedAccountIds({
        submittedIds: idsAfterPatch,
        campaignId: id,
        callerUserId: userId!,
        boosted: stampPremiumRail(
          campaignIsBoosted(campaign),
          parsed.data.premiumRail !== undefined
            ? parsed.data.premiumRail
            : existing.premiumRail,
        ),
      });
      if (!resolvedAccounts.ok) {
        return refusePatch({
          campaignId: id,
          userId,
          status: 422,
          code: PATCH_REFUSAL_CODES.postTargetsRejected,
          reason: "foreign_post_target",
          body: { error: resolvedAccounts.error },
          fields: submittedFields,
        });
      }
      if (resolvedAccounts.prunedIds.length > 0) {
        console.warn(
          `[drive-watch PATCH ${id}] pruned ${resolvedAccounts.prunedIds.length} stale postToAccountIds (no ConnectedAccount row): ${resolvedAccounts.prunedIds.join(", ")}`,
        );
      }
      // Persist the PRUNED list, not the submitted one — otherwise the ghost is
      // written straight back and the folder stays broken. Only when the caller
      // sent the field: a bare rail flip validates the stored ids but must not
      // start writing them back as if the client had chosen them.
      if (parsed.data.postToAccountIds !== undefined) {
        parsed.data.postToAccountIds = resolvedAccounts.accountIds;
      }
    }
  }

  const data: Record<string, unknown> = {};
  const { customTimes, tiktokSettings: _tiktokSettings, instagramSettings: _instagramSettings, ...rest } = parsed.data;

  // Only include explicitly provided fields
  for (const [key, value] of Object.entries(rest)) {
    if (value !== undefined) {
      data[key] = value;
    }
  }
  try { Object.assign(data, driveTikTokFields(parsed.data), driveInstagramFields(parsed.data)); }
  catch (error) { if (error instanceof DriveSwelloSettingsRefusal) return driveConsentRefusal(error); throw error; }

  if (customTimes !== undefined) {
    data.customTimes = customTimes ? JSON.stringify(customTimes) : null;
  }
  if (typeof data.customCaption === "string") {
    data.customCaption = data.customCaption.trim();
  }

  // R2 (raw-guard): reject a config whose EFFECTIVE (post-merge) READY folder
  // aliases the main or RAW folder. Merge the body over the STORED row first —
  // a PATCH that sets ONLY readyFolderId to the already-stored folderId is the
  // body-only-validation hole and must still be rejected.
  const patchAliasError = checkReadyFolderDistinct({
    folderId:
      parsed.data.folderId !== undefined
        ? parsed.data.folderId
        : existing.folderId,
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
    // NOTE this is computed on the EFFECTIVE (merged) row, so a legacy STORED
    // row whose READY already aliases main/raw makes EVERY patch fail — including
    // the bare `{ isActive }` toggle, which touches none of those fields. That is
    // another way the old silent catch could brick the button, so the reason tag
    // records whether the offending value came from the body or from the row.
    return refusePatch({
      campaignId: id,
      userId,
      status: 422,
      code: PATCH_REFUSAL_CODES.driveFolderInvalid,
      reason:
        parsed.data.readyFolderId !== undefined
          ? "ready_alias_in_body"
          : "ready_alias_in_stored_row",
      body: {
        error: "Drive folder validation failed",
        fieldErrors: { readyFolderId: patchAliasError },
      },
      fields: submittedFields,
      extra: `aliasCode=${patchAliasError.code}`,
    });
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
    return refusePatch({
      campaignId: id,
      userId,
      status: 422,
      code: PATCH_REFUSAL_CODES.driveFolderInvalid,
      reason: "drive_rejected_folder_id",
      body: {
        error: "Drive folder validation failed",
        fieldErrors: verification.fieldErrors,
      },
      fields: submittedFields,
      extra: `failed=${Object.keys(verification.fieldErrors).join(",")}`,
    });
  }

  // #SEC-5: guard the write against a mid-save credential swap (see the POST
  // handler for the full rationale). Only a real verified save is guarded.
  const patchCredentialGuard =
    verification.verified && typeof existing.driveRefreshToken === "string"
      ? { driveRefreshToken: existing.driveRefreshToken }
      : {};

  let updated;
  try {
    updated = await withDriveConsentValidation(existing, userId!, campaign, data, tx => tx.driveWatchFolder.update({
      where: { id: existing.id, campaignId: id, swelloUseAccountDefaults: existing.swelloUseAccountDefaults ?? null, igFacebookCrosspost: existing.igFacebookCrosspost ?? null, swelloTrialReel: existing.swelloTrialReel ?? null, tiktokSoundUrl: existing.tiktokSoundUrl ?? null, ...patchCredentialGuard },
      data,
    }));
  } catch (err) {
    if (err instanceof DriveSwelloSettingsRefusal) return driveConsentRefusal(err);
    if (isRecordNotFoundError(err)) {
      return refusePatch({
        campaignId: id,
        userId,
        status: 409,
        code: PATCH_REFUSAL_CODES.credentialsChanged,
        reason: "credential_swap_during_write",
        body: { error: "Drive account changed during save, please retry" },
        fields: submittedFields,
      });
    }
    // An unexpected throw is the ONE path with no refusal shape. Name it before
    // it escapes so the log ties the 500 the user saw to this campaign.
    console.error(
      `[drive-watch PATCH ${id}] unexpected write failure user=${userId}:`,
      err,
    );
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
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const campaign = await verifyCampaignOwnership(id, userId!);
  if (!campaign) {
    return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
  }

  const selection = await selectedWatchFolder(req, id, userId!);
  if (selection.error) return selection.error;
  const existing = selection.folder;
  if (!existing) {
    return NextResponse.json(
      { error: "No Drive watch folder configured for this UGC deal" },
      { status: 404 },
    );
  }

  // Its unfilled rows go back to the deal's queue in the same transaction.
  await prisma.$transaction((tx) => deleteWatchFolderInTx(tx, { id: existing.id, userId: userId!, campaignId: id }));

  return NextResponse.json({ ok: true });
}
