/**
 * GET   /api/editor/creators/[id]/drive-watch
 * PATCH /api/editor/creators/[id]/drive-watch
 *
 * Editor/admin surface for changing the Google Drive watch-folder DESTINATION
 * of a creator the caller is responsible for. Today the creator route
 * (app/api/campaigns/[id]/drive-watch/route.ts) is CREATOR-ONLY; this route lets
 * the org's editors (and platform admins) repoint the folders the watcher
 * imports from, WITHOUT ever exposing the creator's Drive OAuth tokens.
 *
 * `[id]` is the creatorId (the sibling videos/stats routes already use `[id]`;
 * Next.js forbids a differently-named slug at the same path segment).
 *
 * AUTHZ (fence on the SEMANTIC boundary — EditorAssignment rows — never on a
 * seat flag alone; PR #777 lesson):
 *   (a) an EDITOR whose requireEditor().creatorUserIds contains this creatorId —
 *       this covers BOTH brand editors and Ultra/platform editors, because an
 *       Ultra editor's acting org IS the platform org (requireEditor resolves it
 *       the same way for both); OR
 *   (b) a real ADMIN (requireAdmin — the REAL session, never the act-as swap).
 * Everything else (VA, plain creator, unassigned/wrong-org editor) → UNIFORM 404
 * with no existence oracle. No session at all → 401.
 *
 * The PATCH additionally re-verifies that the target campaign is OWNED by this
 * creator (campaign.userId === creatorId) before any write — an assigned editor
 * cannot smuggle another creator's campaignId in the body and cross-write.
 *
 * All folder-destination invariants are REUSED from
 * lib/drive/watch-folder-validation.ts — the same helpers the creator route
 * uses — so validation stays identical across both surfaces.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireEditor } from "@/lib/editor/auth";
import { requireAdmin } from "@/lib/admin-auth";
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

// ─── Authz ──────────────────────────────────────────────────────────────────

type CallerAuth =
  | { authorized: true; mode: "editor" | "admin" }
  | { authorized: false; response: NextResponse };

/**
 * Resolve whether the caller may manage `creatorId`'s Drive watch config.
 * Uniform 404 for every authenticated-but-unauthorized caller (no oracle);
 * 401 only when there is no session at all.
 */
async function authorizeCreatorDriveWatch(creatorId: string): Promise<CallerAuth> {
  // (a) Editor assigned to this creator in their acting org. requireEditor
  // double-scopes (assignment row AND creator still a member of the org), and
  // resolves the SAME way for brand and Ultra/platform editors.
  const editor = await requireEditor();
  if (!editor.error && editor.creatorUserIds.includes(creatorId)) {
    return { authorized: true, mode: "editor" };
  }

  // (b) Real ADMIN. requireAdmin reads the REAL session (getServerSession) — it
  // deliberately does NOT go through resolveEffectiveSession, so an admin acts
  // as themselves here, never via the act-as swap.
  const admin = await requireAdmin();
  if (!admin.error) {
    return { authorized: true, mode: "admin" };
  }

  // Neither path authorized. Distinguish "no session" (401) from
  // "authenticated but not permitted" (uniform 404). `editor.error` is null in
  // the case where the caller IS an editor but this creator is out of scope —
  // optional chaining keeps that a 404, not a 401.
  const unauthenticated =
    editor.error?.status === 401 && admin.error.status === 401;
  return {
    authorized: false,
    response: unauthenticated
      ? NextResponse.json({ error: "Unauthorized" }, { status: 401 })
      : NextResponse.json({ error: "Creator not found" }, { status: 404 }),
  };
}

// ─── Sanitizers ───────────────────────────────────────────────────────────────

/**
 * The ONLY watch-folder fields an editor/admin needs to see. Deliberately omits
 * every credential column (driveAccessToken/driveRefreshToken/driveTokenExpiry
 * are never selected); `driveConnected` is a derived boolean so the UI can warn
 * when Drive is disconnected (a save would then persist ids UNVERIFIED).
 */
interface EditorWatchRow {
  id: string;
  campaignId: string;
  folderId: string;
  folderName: string;
  rawFolderId: string | null;
  rawFolderName: string | null;
  readyFolderId: string | null;
  readyFolderName: string | null;
  isActive: boolean;
  driveTokenExpiry: Date | null;
  campaign: { id: string; name: string };
}

function sanitizeEditorWatchRow(wf: EditorWatchRow) {
  return {
    id: wf.id,
    campaignId: wf.campaignId,
    campaignName: wf.campaign.name,
    folderId: wf.folderId,
    folderName: wf.folderName,
    rawFolderId: wf.rawFolderId,
    rawFolderName: wf.rawFolderName,
    readyFolderId: wf.readyFolderId,
    readyFolderName: wf.readyFolderName,
    isActive: wf.isActive,
    driveConnected: !!wf.driveTokenExpiry,
  };
}

// Explicit projection — tokens are NEVER loaded from the DB, so they can never
// leak into a response.
const EDITOR_WATCH_SELECT = {
  id: true,
  campaignId: true,
  folderId: true,
  folderName: true,
  rawFolderId: true,
  rawFolderName: true,
  readyFolderId: true,
  readyFolderName: true,
  isActive: true,
  driveTokenExpiry: true,
  campaign: { select: { id: true, name: true } },
} as const;

// ─── GET ────────────────────────────────────────────────────────────────────

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id: creatorId } = await params;

  const auth = await authorizeCreatorDriveWatch(creatorId);
  if (!auth.authorized) return auth.response;

  // Double-scope on the semantic boundary: only watch rows whose CAMPAIGN is
  // owned by this creator. A creator may run several campaigns → several rows.
  const watchFolders = await prisma.driveWatchFolder.findMany({
    where: { campaign: { userId: creatorId } },
    select: EDITOR_WATCH_SELECT,
    orderBy: { createdAt: "asc" },
  });

  return NextResponse.json({
    configs: watchFolders.map(sanitizeEditorWatchRow),
  });
}

// ─── PATCH ────────────────────────────────────────────────────────────────────

// Destination-only patch: the owner directive is to let editors/admins change
// WHICH Drive folders the watcher imports from — not the schedule, post targets,
// or active flag (those stay creator-owned on the campaign route). `null` on the
// ULTRA ids clears them (→ single-folder behavior), mirroring the campaign PATCH.
const editorPatchSchema = z.object({
  watchFolderId: z.string().min(1).optional(),
  campaignId: z.string().min(1),
  folderId: DRIVE_FOLDER_ID.optional(),
  folderName: FOLDER_NAME.optional(),
  rawFolderId: DRIVE_FOLDER_ID.nullable().optional(),
  rawFolderName: z.string().min(1).nullable().optional(),
  readyFolderId: DRIVE_FOLDER_ID.nullable().optional(),
  readyFolderName: z.string().min(1).nullable().optional(),
});

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id: creatorId } = await params;

  const auth = await authorizeCreatorDriveWatch(creatorId);
  if (!auth.authorized) return auth.response;

  const body = await req.json();
  const parsed = editorPatchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid input", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  const { campaignId } = parsed.data;

  // IDOR GUARD (the load-bearing cross-write fence): the target campaign MUST be
  // owned by this creator. An assigned editor passing ANOTHER creator's
  // campaignId here resolves to null → uniform 404, and NOTHING is written. This
  // is identical whether the campaignId is bogus or belongs to another creator,
  // so there is no cross-creator existence oracle.
  // Repointing the watch folders is an auto-import WRITE path, so it reads the
  // SAME row set the creator's own pickers do (`plannableCampaignWhere`) rather
  // than a hand-written userId filter — which is how it previously accepted an
  // archived campaign and an admin-owned group TEMPLATE (`isMaster`).
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, ...plannableCampaignWhere(creatorId) },
    // userId + brandId feed the org-root guard below (dual-account F1). Neither
    // is exposed on the wire.
    select: { id: true, name: true, userId: true, brandId: true },
  });
  if (!campaign) {
    return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
  }

  // Dual-account F1 (task #75 D5): repointing the watch folders on an org-root
  // program campaign (userId === brandId) would let the poller auto-import
  // (self-payment) into it. An editor/admin must never do that either — return
  // the SAME uniform 404 as the ownership miss (no cross-creator oracle).
  if (isOrgRootBrandCampaign(campaign)) {
    return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
  }

  const folders = await prisma.driveWatchFolder.findMany({
    where: { campaignId, userId: creatorId, ...(parsed.data.watchFolderId ? { id: parsed.data.watchFolderId } : {}) },
    take: 2,
  });
  if (folders.length > 1) return NextResponse.json({ error: "Choose a Drive folder" }, { status: 409 });
  const existing = folders[0] ?? null;
  if (!existing) {
    return NextResponse.json(
      { error: "No Drive watch folder configured for this UGC deal" },
      { status: 404 },
    );
  }

  // Build the write set from explicitly-provided destination fields only.
  const data: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parsed.data)) {
    if (key === "campaignId") continue;
    if (value !== undefined) data[key] = value;
  }

  // Destination-only authority cannot move the creator's saved music choice
  // to a different source folder. The creator must reconfirm or clear it.
  if (existing.tiktokSoundUrl != null && ["folderId", "rawFolderId", "readyFolderId"].some(key =>
    key in data && data[key] !== existing[key as keyof typeof existing])) {
    return NextResponse.json(
      { error: "Ask the creator to confirm or clear the TikTok sound before changing these Drive folders." },
      { status: 409 },
    );
  }

  // #780 activation guard: never leave an ACTIVE row with no usable folder id
  // (that shape floods DRIVE_READY_FOLDER_MISSING every poll). The editor cannot
  // toggle isActive, so the effective active flag is the stored one; but they
  // CAN null out the ULTRA ids, so re-check the effective folder columns.
  const effectiveFolderId =
    parsed.data.folderId !== undefined ? parsed.data.folderId : existing.folderId;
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
  if (existing.isActive && noUsableFolder) {
    return NextResponse.json(
      {
        error:
          "Cannot clear the Drive folder while auto-import is active: set a folderId (or readyFolderId) instead of leaving none.",
      },
      { status: 400 },
    );
  }

  // R2 (raw-guard): the EFFECTIVE (post-merge) READY folder must not alias the
  // main or RAW folder — reuse the shared helper on the merged values.
  const aliasError = checkReadyFolderDistinct({
    folderId: effectiveFolderId,
    rawFolderId: effectiveRawFolderId,
    readyFolderId: effectiveReadyFolderId,
  });
  if (aliasError) {
    return NextResponse.json(
      {
        error: "Drive folder validation failed",
        fieldErrors: { readyFolderId: aliasError },
      },
      { status: 422 },
    );
  }

  // #712 / #SEC-4: verify any newly-SET id against Drive (using the creator's
  // stored credential on `existing`). `null` clears → nothing to verify. The
  // legacy `folderId` is the effective import source only when there is no READY
  // id, so it is verified just in that case. Fails OPEN (warning) on transient /
  // absent creds — see verifyDriveFolders.
  const checks: DriveFolderCheck[] = [];
  if (typeof parsed.data.rawFolderId === "string") {
    checks.push({ field: "rawFolderId", id: parsed.data.rawFolderId });
  }
  if (typeof parsed.data.readyFolderId === "string") {
    checks.push({ field: "readyFolderId", id: parsed.data.readyFolderId });
  }
  const readyAfterPatch =
    parsed.data.readyFolderId !== undefined
      ? parsed.data.readyFolderId
      : existing.readyFolderId;
  if (typeof parsed.data.folderId === "string" && !readyAfterPatch) {
    checks.push({ field: "folderId", id: parsed.data.folderId });
  }
  const verification = await verifyDriveFolders(existing.id, checks);
  if (!verification.ok) {
    return NextResponse.json(
      { error: "Drive folder validation failed", fieldErrors: verification.fieldErrors },
      { status: 422 },
    );
  }

  // #SEC-5: pin the credential identity between validate and write. Only a real
  // verified save is guarded (a fail-open save validated nothing). A concurrent
  // OAuth reconnect that rotated driveRefreshToken → 0-row update → 409 retry.
  const credentialGuard =
    verification.verified && typeof existing.driveRefreshToken === "string"
      ? { driveRefreshToken: existing.driveRefreshToken }
      : {};

  let updated;
  try {
    updated = await prisma.driveWatchFolder.update({
      where: {
        id: existing.id,
        campaignId,
        swelloUseAccountDefaults: existing.swelloUseAccountDefaults ?? null,
        igFacebookCrosspost: existing.igFacebookCrosspost ?? null,
        swelloTrialReel: existing.swelloTrialReel ?? null,
        tiktokSoundUrl: existing.tiktokSoundUrl ?? null,
        ...credentialGuard,
      },
      data,
      select: EDITOR_WATCH_SELECT,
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

  const payload = sanitizeEditorWatchRow(updated);
  return NextResponse.json(
    verification.warning
      ? { ...payload, driveValidationWarning: verification.warning }
      : payload,
  );
}
