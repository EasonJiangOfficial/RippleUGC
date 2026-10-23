/**
 * Editor/admin Drive watch-folder DESTINATION route.
 *
 * Negative-heavy authz + validation matrix for
 * GET/PATCH /api/editor/creators/[id]/drive-watch — the surface that lets an
 * org's editors (and platform admins) repoint the Google Drive folders the
 * watcher imports from, without exposing the creator's Drive OAuth tokens.
 *
 * Fence is on the SEMANTIC boundary (EditorAssignment scope via
 * requireEditor().creatorUserIds, OR requireAdmin), never a seat flag (PR #777).
 * Uniform 404 for every authenticated-but-unauthorized caller (no oracle);
 * 401 only when there is no session at all. The PATCH additionally re-checks
 * campaign.userId === creatorId so an assigned editor cannot cross-write another
 * creator's campaign.
 *
 * Honest mocks: the two leaf Drive calls (getValidDriveAccessToken +
 * getDriveFileMetadata) are mocked; the REAL shared validation helpers
 * (verifyDriveFolders / checkReadyFolderDistinct / the zod pins) run.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const {
  requireEditorMock,
  requireAdminMock,
  prismaMock,
  getValidDriveAccessTokenMock,
  getDriveFileMetadataMock,
  DriveNotConnectedError,
} = vi.hoisted(() => {
  class DriveNotConnectedError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "DriveNotConnectedError";
    }
  }
  return {
    requireEditorMock: vi.fn(),
    requireAdminMock: vi.fn(),
    prismaMock: {
      campaign: { findFirst: vi.fn() },
      driveWatchFolder: {
        findMany: vi.fn(), findUnique: vi.fn(),
        update: vi.fn(),
      },
    },
    getValidDriveAccessTokenMock: vi.fn(),
    getDriveFileMetadataMock: vi.fn(),
    DriveNotConnectedError,
  };
});

vi.mock("@/lib/editor/auth", () => ({ requireEditor: requireEditorMock }));
vi.mock("@/lib/admin-auth", () => ({ requireAdmin: requireAdminMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/drive/access-token", () => ({
  getValidDriveAccessToken: getValidDriveAccessTokenMock,
  DriveNotConnectedError,
}));
vi.mock("@/lib/drive/folder-metadata", () => ({
  getDriveFileMetadata: getDriveFileMetadataMock,
  DRIVE_FOLDER_MIME: "application/vnd.google-apps.folder",
}));

import { GET, PATCH } from "../route";

const FOLDER_MIME = "application/vnd.google-apps.folder";

// ─── Fixtures ─────────────────────────────────────────────────────────────────

// Simulated DB: camp1 belongs to creator cA; campX belongs to a DIFFERENT
// creator cB. The mock rejects a scoped lookup whose userId doesn't own the row.
const CAMPAIGN_DB: Record<
  string,
  { id: string; name: string; userId: string; brandId: string | null }
> = {
  camp1: { id: "camp1", name: "Camp One", userId: "cA", brandId: null },
  campX: { id: "campX", name: "Foreign Camp", userId: "cB", brandId: null },
  // task #75 D5: cA is an isCreatorEnabled brand owner whose org-root program
  // campaign has userId === brandId. The scoped lookup (userId: creatorId) still
  // MATCHES it, so only the org-root guard can stop a repoint here.
  campRoot: { id: "campRoot", name: "Org Root", userId: "cA", brandId: "cA" },
};

const EXISTING_ROW = {
  id: "wf-1",
  campaignId: "camp1",
  folderId: "main1",
  folderName: "Main",
  rawFolderId: "raw1" as string | null,
  rawFolderName: "Raw" as string | null,
  readyFolderId: "ready1" as string | null,
  readyFolderName: "Ready" as string | null,
  isActive: true,
  driveRefreshToken: "enc-refresh" as string | null,
  driveTokenExpiry: new Date("2026-08-01T00:00:00.000Z") as Date | null,
};

// Narrow shape the route selects on update (never includes tokens).
const UPDATED_ROW = {
  id: "wf-1",
  campaignId: "camp1",
  folderId: "main1",
  folderName: "Renamed",
  rawFolderId: "raw1",
  rawFolderName: "Raw",
  readyFolderId: "ready1",
  readyFolderName: "Ready",
  isActive: true,
  driveTokenExpiry: new Date("2026-08-01T00:00:00.000Z"),
  campaign: { id: "camp1", name: "Camp One" },
};

function editorOk(creatorUserIds: string[]) {
  return {
    userId: "ed1",
    brandId: "org1",
    creatorUserIds,
    isHeadEditor: false,
    error: null,
  };
}
function editorErr(status: 401 | 403, msg: string) {
  return {
    userId: null,
    brandId: null,
    creatorUserIds: null,
    isHeadEditor: null,
    error: NextResponse.json({ error: msg }, { status }),
  };
}
function adminOk() {
  return { userId: "admin1", error: null };
}
function adminErr(status: 401 | 403, msg: string) {
  return { userId: null, error: NextResponse.json({ error: msg }, { status }) };
}

function patchReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/editor/creators/cA/drive-watch", {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}
function getReq(): NextRequest {
  return new NextRequest("http://localhost/api/editor/creators/cA/drive-watch");
}
const paramsCA = Promise.resolve({ id: "cA" });

describe("editor destination changes preserve creator sound consent", () => {
  beforeEach(() => {
    getValidDriveAccessTokenMock.mockResolvedValue("qa-token");
    getDriveFileMetadataMock.mockResolvedValue({ id: "new-folder", mimeType: FOLDER_MIME, trashed: false });
  });
  it.each(["folderId", "readyFolderId", "rawFolderId"])("refuses changing %s with saved sound", async field => {
    requireEditorMock.mockResolvedValue(editorOk(["cA"]));
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue({ ...EXISTING_ROW, swelloUseAccountDefaults: true, tiktokSoundUrl: "https://www.tiktok.com/music/example-12345" });
    const response = await PATCH(patchReq({ campaignId: "camp1", [field]: "new-folder" }), { params: paramsCA });
    expect(response.status).toBe(409);
    expect((await response.json()).error).toMatch(/creator.*sound/i);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });
  it("refuses a concurrent sound grant between read and write", async () => {
    requireEditorMock.mockResolvedValue(editorOk(["cA"]));
    const live = { ...EXISTING_ROW, swelloUseAccountDefaults: true, igFacebookCrosspost: null, tiktokSoundUrl: null as string | null };
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue({ ...live });
    prismaMock.driveWatchFolder.update.mockImplementation(async ({ where }) => {
      live.tiktokSoundUrl = "https://www.tiktok.com/music/example-12345";
      if ("tiktokSoundUrl" in where && where.tiktokSoundUrl !== live.tiktokSoundUrl) throw { code: "P2025" };
      return UPDATED_ROW;
    });
    const response = await PATCH(patchReq({ campaignId: "camp1", readyFolderId: "new-folder" }), { params: paramsCA });
    expect(response.status).toBe(409);
  });
});

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.driveWatchFolder.findMany.mockImplementation(async args => {
    if (args.select) return [UPDATED_ROW];
    const folder = await prismaMock.driveWatchFolder.findUnique(args);
    return folder ? [folder] : [];
  });
  // Default: caller is neither editor nor admin (authenticated but unpermitted).
  requireEditorMock.mockResolvedValue(editorErr(403, "Editor access required"));
  requireAdminMock.mockResolvedValue(adminErr(403, "Forbidden"));

  prismaMock.campaign.findFirst.mockImplementation(
    async ({ where }: { where: { id: string; userId?: string } }) => {
      const row = CAMPAIGN_DB[where.id];
      if (!row) return null;
      if (where.userId !== undefined && row.userId !== where.userId) return null;
      // Return the columns the route selects (id, name, userId, brandId). userId
      // + brandId feed the org-root guard; id/name feed the rest of the flow.
      return {
        id: row.id,
        name: row.name,
        userId: row.userId,
        brandId: row.brandId,
      };
    },
  );
  prismaMock.driveWatchFolder.findUnique.mockResolvedValue({ ...EXISTING_ROW });
  prismaMock.driveWatchFolder.update.mockResolvedValue({ ...UPDATED_ROW });
  prismaMock.driveWatchFolder.findMany.mockImplementation(async args => {
    const folder = await prismaMock.driveWatchFolder.findUnique(args);
    return folder ? [{ ...folder, campaign: { id: "camp1", name: "Camp One" } }] : [];
  });
});

// ─── PATCH: authz matrix ──────────────────────────────────────────────────────

describe("PATCH authz — semantic-boundary fence, uniform 404", () => {
  it("unauthenticated (no session anywhere) → 401, no work", async () => {
    requireEditorMock.mockResolvedValue(editorErr(401, "Unauthorized"));
    requireAdminMock.mockResolvedValue(adminErr(401, "Unauthorized"));

    const res = await PATCH(patchReq({ campaignId: "camp1", folderName: "X" }), {
      params: paramsCA,
    });
    expect(res.status).toBe(401);
    expect(prismaMock.campaign.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("VA / plain non-editor non-admin → 404 (no oracle), no write", async () => {
    // requireEditor 403 (has session, no EDITOR seat), requireAdmin 403.
    const res = await PATCH(patchReq({ campaignId: "camp1", folderName: "X" }), {
      params: paramsCA,
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Creator not found" });
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("editor NOT assigned this creator (or a different org with same-name creator) → 404", async () => {
    requireEditorMock.mockResolvedValue(editorOk(["cB"])); // cA not in scope
    const res = await PATCH(patchReq({ campaignId: "camp1", folderName: "X" }), {
      params: paramsCA,
    });
    expect(res.status).toBe(404);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("assigned BRAND editor → 200, updates only the provided field", async () => {
    requireEditorMock.mockResolvedValue(editorOk(["cA"]));
    const res = await PATCH(patchReq({ campaignId: "camp1", folderName: "Renamed" }), {
      params: paramsCA,
    });
    expect(res.status).toBe(200);
    const call = prismaMock.driveWatchFolder.update.mock.calls[0][0];
    expect(call.data).toEqual({ folderName: "Renamed" });
    expect(call.where.campaignId).toBe("camp1");
  });

  it("assigned PLATFORM/Ultra editor (platform org resolves via requireEditor) → 200", async () => {
    // An Ultra editor's acting org IS the platform org, so requireEditor returns
    // the ultra creator in creatorUserIds exactly like a brand editor.
    requireEditorMock.mockResolvedValue(editorOk(["cA", "ultra-x"]));
    const res = await PATCH(patchReq({ campaignId: "camp1", folderName: "Renamed" }), {
      params: paramsCA,
    });
    expect(res.status).toBe(200);
    expect(prismaMock.driveWatchFolder.update).toHaveBeenCalledTimes(1);
  });

  it("real ADMIN (not an editor) → 200", async () => {
    requireEditorMock.mockResolvedValue(editorErr(403, "Editor access required"));
    requireAdminMock.mockResolvedValue(adminOk());
    const res = await PATCH(patchReq({ campaignId: "camp1", folderName: "Renamed" }), {
      params: paramsCA,
    });
    expect(res.status).toBe(200);
    expect(prismaMock.driveWatchFolder.update).toHaveBeenCalledTimes(1);
  });
});

// ─── PATCH: IDOR (the load-bearing cross-write fence) ──────────────────────────

describe("PATCH IDOR — campaign must be owned by this creator", () => {
  it("assigned editor passing ANOTHER creator's campaignId → 404, NEVER writes", async () => {
    requireEditorMock.mockResolvedValue(editorOk(["cA"])); // authorized for cA
    // campX is owned by cB, not cA → scoped lookup returns null.
    const res = await PATCH(patchReq({ campaignId: "campX", folderName: "Hijack" }), {
      params: paramsCA,
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "UGC Deal not found" });
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
    // The ownership lookup MUST be scoped by userId (creatorId) — the fence.
    // It reads plannableCampaignWhere, so it also carries isMaster: false and
    // archivedAt: null (a repoint is an auto-import write path, same row set as
    // the creator's own pickers). userId + brandId are also selected to feed
    // the org-root guard (task #75).
    expect(prismaMock.campaign.findFirst).toHaveBeenCalledWith({
      where: { id: "campX", userId: "cA", isMaster: false, archivedAt: null },
      select: { id: true, name: true, userId: true, brandId: true },
    });
  });

  it("no watch folder configured for the campaign → 404, no write", async () => {
    requireEditorMock.mockResolvedValue(editorOk(["cA"]));
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(null);
    const res = await PATCH(patchReq({ campaignId: "camp1", folderName: "X" }), {
      params: paramsCA,
    });
    expect(res.status).toBe(404);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });
});

// ─── PATCH: org-root guard (task #75 D5) ──────────────────────────────────────

describe("PATCH org-root guard — editor cannot repoint a self-payment campaign", () => {
  // Adversarial 1: an ASSIGNED editor (fully authorized for cA) passing cA's
  // org-root campaign (userId === brandId) → 404, NEVER writes. The scoped
  // ownership lookup MATCHES the row (it IS cA's), so only the org-root guard
  // stops it — this is the seam the pay-cycle backstop alone did not close.
  it("assigned editor repointing cA's org-root campaign → 404, NEVER writes", async () => {
    requireEditorMock.mockResolvedValue(editorOk(["cA"]));
    const res = await PATCH(patchReq({ campaignId: "campRoot", folderName: "X" }), {
      params: paramsCA,
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "UGC Deal not found" });
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
    // Fail-closed BEFORE touching the watch folder at all.
    expect(prismaMock.driveWatchFolder.findUnique).not.toHaveBeenCalled();
  });

  // Adversarial 2: a real ADMIN is likewise blocked — the guard is on the
  // campaign shape, not the caller's role, so no privileged path bypasses it.
  it("real ADMIN repointing an org-root campaign → 404, NEVER writes", async () => {
    requireEditorMock.mockResolvedValue(editorErr(403, "Editor access required"));
    requireAdminMock.mockResolvedValue(adminOk());
    const res = await PATCH(patchReq({ campaignId: "campRoot", folderName: "X" }), {
      params: paramsCA,
    });
    expect(res.status).toBe(404);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
    expect(prismaMock.driveWatchFolder.findUnique).not.toHaveBeenCalled();
  });

  // Happy path: a normal creator campaign (camp1, brandId null) still repoints —
  // the guard does not over-block real creator campaigns.
  it("assigned editor repointing a normal creator campaign → 200, writes once", async () => {
    requireEditorMock.mockResolvedValue(editorOk(["cA"]));
    const res = await PATCH(patchReq({ campaignId: "camp1", folderName: "Renamed" }), {
      params: paramsCA,
    });
    expect(res.status).toBe(200);
    expect(prismaMock.driveWatchFolder.update).toHaveBeenCalledTimes(1);
  });
});

// ─── PATCH: validation preserved (shared helpers) ─────────────────────────────

describe("PATCH validation — reused invariants", () => {
  beforeEach(() => requireEditorMock.mockResolvedValue(editorOk(["cA"])));

  it("empty folderId → 400, no write", async () => {
    const res = await PATCH(patchReq({ campaignId: "camp1", folderId: "" }), {
      params: paramsCA,
    });
    expect(res.status).toBe(400);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("whitespace folderId → 400 (charset pin), no write", async () => {
    const res = await PATCH(patchReq({ campaignId: "camp1", folderId: "   " }), {
      params: paramsCA,
    });
    expect(res.status).toBe(400);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("blank (whitespace) folderName → 400, no write", async () => {
    const res = await PATCH(patchReq({ campaignId: "camp1", folderName: "   " }), {
      params: paramsCA,
    });
    expect(res.status).toBe(400);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("READY aliasing MAIN → 422, no write", async () => {
    const res = await PATCH(patchReq({ campaignId: "camp1", readyFolderId: "main1" }), {
      params: paramsCA,
    });
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.fieldErrors.readyFolderId.code).toBe("READY_ALIASES_MAIN");
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("READY aliasing RAW (existing raw folder) → 422, no write", async () => {
    const res = await PATCH(patchReq({ campaignId: "camp1", readyFolderId: "raw1" }), {
      params: paramsCA,
    });
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.fieldErrors.readyFolderId.code).toBe("READY_ALIASES_RAW");
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("clearing all folders while ACTIVE → 400 (#780 activation guard)", async () => {
    // existing.folderId is a legacy blank stub, active with only ULTRA ids.
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue({
      ...EXISTING_ROW,
      folderId: "",
      rawFolderId: "raw1",
      readyFolderId: "ready1",
      isActive: true,
    });
    const res = await PATCH(
      patchReq({ campaignId: "camp1", rawFolderId: null, readyFolderId: null }),
      { params: paramsCA },
    );
    expect(res.status).toBe(400);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });
});

// ─── PATCH: Drive verification (fail-closed on definitive, open on transient) ──

describe("PATCH Drive verification of newly-set ids", () => {
  beforeEach(() => requireEditorMock.mockResolvedValue(editorOk(["cA"])));

  it("new READY id that Drive confirms is a folder → 200 + credential-swap guard", async () => {
    getValidDriveAccessTokenMock.mockResolvedValue("tok");
    getDriveFileMetadataMock.mockResolvedValue({ mimeType: FOLDER_MIME, trashed: false });
    prismaMock.driveWatchFolder.update.mockResolvedValue({
      ...UPDATED_ROW,
      readyFolderId: "ready_new",
    });

    const res = await PATCH(
      patchReq({ campaignId: "camp1", readyFolderId: "ready_new" }),
      { params: paramsCA },
    );
    expect(res.status).toBe(200);
    const call = prismaMock.driveWatchFolder.update.mock.calls[0][0];
    // #SEC-5: verified save pins driveRefreshToken in the WHERE.
    expect(call.where.driveRefreshToken).toBe("enc-refresh");
    expect(call.data).toEqual({ readyFolderId: "ready_new" });
  });

  it("new READY id that Drive says is a FILE → 422 NOT_A_FOLDER, no write", async () => {
    getValidDriveAccessTokenMock.mockResolvedValue("tok");
    getDriveFileMetadataMock.mockResolvedValue({ mimeType: "video/mp4", trashed: false });

    const res = await PATCH(
      patchReq({ campaignId: "camp1", readyFolderId: "afileid" }),
      { params: paramsCA },
    );
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.fieldErrors.readyFolderId.code).toBe("NOT_A_FOLDER");
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("Drive not connected → fail-open save with warning (no hard block)", async () => {
    getValidDriveAccessTokenMock.mockRejectedValue(
      new DriveNotConnectedError("not connected"),
    );
    prismaMock.driveWatchFolder.update.mockResolvedValue({
      ...UPDATED_ROW,
      readyFolderId: "ready_new",
    });
    const res = await PATCH(
      patchReq({ campaignId: "camp1", readyFolderId: "ready_new" }),
      { params: paramsCA },
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.driveValidationWarning).toMatch(/without verification/i);
    const call = prismaMock.driveWatchFolder.update.mock.calls[0][0];
    // Fail-open save validated nothing → NO credential guard on the write.
    expect(call.where.driveRefreshToken).toBeUndefined();
  });
});

// ─── GET: authz + no-leak ─────────────────────────────────────────────────────

describe("GET — authz + narrow no-token projection", () => {
  it("unauthenticated → 401, no read", async () => {
    requireEditorMock.mockResolvedValue(editorErr(401, "Unauthorized"));
    requireAdminMock.mockResolvedValue(adminErr(401, "Unauthorized"));
    const res = await GET(getReq(), { params: paramsCA });
    expect(res.status).toBe(401);
    expect(prismaMock.driveWatchFolder.findMany).not.toHaveBeenCalled();
  });

  it("unassigned editor → 404, no read", async () => {
    requireEditorMock.mockResolvedValue(editorOk(["cB"]));
    const res = await GET(getReq(), { params: paramsCA });
    expect(res.status).toBe(404);
    expect(prismaMock.driveWatchFolder.findMany).not.toHaveBeenCalled();
  });

  it("assigned editor → 200 configs, scoped by campaign.userId, NO tokens leaked", async () => {
    requireEditorMock.mockResolvedValue(editorOk(["cA"]));
    const res = await GET(getReq(), { params: paramsCA });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.configs).toHaveLength(1);
    expect(body.configs[0]).toMatchObject({
      campaignId: "camp1",
      campaignName: "Camp One",
      folderId: "main1",
      readyFolderId: "ready1",
      rawFolderId: "raw1",
      isActive: true,
      driveConnected: true,
    });
    // Double-scope on the creator's campaigns.
    expect(prismaMock.driveWatchFolder.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { campaign: { userId: "cA" } } }),
    );
    // No credential/token field may appear anywhere in the payload.
    expect(JSON.stringify(body)).not.toMatch(
      /driveAccessToken|driveRefreshToken|driveTokenExpiry/,
    );
  });

  it("real ADMIN → 200", async () => {
    requireEditorMock.mockResolvedValue(editorErr(403, "Editor access required"));
    requireAdminMock.mockResolvedValue(adminOk());
    const res = await GET(getReq(), { params: paramsCA });
    expect(res.status).toBe(200);
  });
});
