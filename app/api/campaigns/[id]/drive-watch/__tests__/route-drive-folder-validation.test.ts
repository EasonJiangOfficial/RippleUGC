/**
 * #712 LOW — save-time Drive-folder VERIFICATION for the drive-watch write
 * route (POST/PATCH). The ULTRA rawFolderId/readyFolderId are resolved against
 * Drive metadata before they persist:
 *   - a valid FOLDER id saves (no warning, exact write happens);
 *   - a non-folder mimeType is rejected 422 naming the offending field, NO write;
 *   - a Drive 404 (id does not exist) is rejected 422, NO write;
 *   - a Drive credential/network failure FAILS OPEN — the save still succeeds
 *     and a machine-readable `driveValidationWarning` is surfaced.
 *
 * Honest mocks: `getValidDriveAccessToken` + `getDriveFileMetadata` are the two
 * leaf Drive calls; the REAL route orchestration + zod + prisma-write shaping
 * run so we assert the ACTUAL status codes and the EXACT persisted payloads.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  requireSessionMock,
  requireProUserMock,
  resolveActingUserIdMock,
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
    requireSessionMock: vi.fn(),
    requireProUserMock: vi.fn(),
    resolveActingUserIdMock: vi.fn(),
    prismaMock: {
      campaign: { findFirst: vi.fn() },
      connectedAccount: { findMany: vi.fn() },
      driveWatchFolder: {
        findMany: vi.fn(), findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
      },
    },
    getValidDriveAccessTokenMock: vi.fn(),
    getDriveFileMetadataMock: vi.fn(),
    DriveNotConnectedError,
  };
});

vi.mock("@/lib/session", () => ({ requireSession: requireSessionMock }));
vi.mock("@/lib/plan", () => ({ requireSoftwareFeatureUser: requireProUserMock }));
vi.mock("@/lib/community", () => ({
  resolveActingUserId: resolveActingUserIdMock,
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/drive/access-token", () => ({
  getValidDriveAccessToken: getValidDriveAccessTokenMock,
  DriveNotConnectedError,
}));
vi.mock("@/lib/drive/folder-metadata", () => ({
  getDriveFileMetadata: getDriveFileMetadataMock,
  DRIVE_FOLDER_MIME: "application/vnd.google-apps.folder",
}));

import { POST, PATCH } from "@/app/api/campaigns/[id]/drive-watch/route";

const USER_ID = "user-1";
const CAMPAIGN_ID = "camp-1";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const params = Promise.resolve({ id: CAMPAIGN_ID });

const validCreateBody = {
  folderId: "abc123_-",
  folderName: "My Folder",
  postToAccountIds: ["acct-1"],
};

function makePostReq(body: unknown): NextRequest {
  return new NextRequest(
    `http://localhost/api/campaigns/${CAMPAIGN_ID}/drive-watch`,
    {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    },
  );
}

function makePatchReq(body: unknown): NextRequest {
  return new NextRequest(
    `http://localhost/api/campaigns/${CAMPAIGN_ID}/drive-watch`,
    {
      method: "PATCH",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    },
  );
}

/** DriveWatchFolder row with a connected credential (so verification runs). */
function connectedRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "wf-1",
    campaignId: CAMPAIGN_ID,
    folderId: "abc123_-",
    folderName: "My Folder",
    rawFolderId: null,
    rawFolderName: null,
    readyFolderId: null,
    readyFolderName: null,
    lastCheckedAt: new Date(),
    isActive: true,
    scheduleInterval: null,
    scheduleStartTime: null,
    customTimes: null,
    timezone: null,
    autoApprove: true,
    postToAccountIds: ["acct-1"],
    driveTokenExpiry: new Date(Date.now() + 3_600_000),
    youtubePrivacy: null,
    youtubeCategoryId: null,
    youtubeMadeForKids: null,
    tiktokPrivacyLevel: null,
    tiktokAllowComment: true,
    tiktokAllowDuet: false,
    tiktokAllowStitch: false,
    tiktokIsBrandOrganic: false,
    tiktokIsBrandedContent: false,
    igTrialReelType: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function folderMeta(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "READY_id-02",
    name: "READY out",
    mimeType: FOLDER_MIME,
    trashed: false,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.driveWatchFolder.findMany.mockImplementation(async (args) => {
    const folder = await prismaMock.driveWatchFolder.findUnique(args);
    return folder ? [folder] : [];
  });
  requireProUserMock.mockResolvedValue({ userId: USER_ID, error: null });
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
  resolveActingUserIdMock.mockResolvedValue({
    actingUserId: USER_ID,
    error: null,
  });
  prismaMock.campaign.findFirst.mockResolvedValue({
    id: CAMPAIGN_ID,
    userId: USER_ID,
    archivedAt: null,
  });
  // #SEC-1 ownership check defaults to all-owned (echo one row per requested id)
  // so these Drive-validation tests exercise the folder-verification path.
  prismaMock.connectedAccount.findMany.mockImplementation(
    // The route selects `userId` too, so it can tell a FOREIGN account
    // (reject) from a GHOST id with no row at all (prune) — see
    // lib/drive/post-to-account-ids.ts. Echo the caller as the owner.
    async ({ where }: { where: { id: { in: string[] } } }) =>
      where.id.in.map((id) => ({ id, userId: USER_ID })),
  );
  getValidDriveAccessTokenMock.mockResolvedValue("ya29.token");
});

/** An axios-shaped Drive error carrying an HTTP status (for the 403/401 paths). */
function driveHttpError(status: number): Error {
  return Object.assign(new Error(`HTTP ${status}`), {
    isAxiosError: true,
    response: { status },
  });
}

describe("valid Drive FOLDER id saves (verification passes, no warning)", () => {
  it("POST onto a connected row: verifies both ids then persists them exactly", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(connectedRow());
    getDriveFileMetadataMock
      .mockResolvedValueOnce(folderMeta({ id: "RAW_id-01", name: "RAW drop" }))
      .mockResolvedValueOnce(folderMeta({ id: "READY_id-02" }));
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      connectedRow({
        rawFolderId: "RAW_id-01",
        rawFolderName: "RAW drop",
        readyFolderId: "READY_id-02",
        readyFolderName: "READY out",
      }),
    );

    const res = await POST(
      makePostReq({
        ...validCreateBody,
        rawFolderId: "RAW_id-01",
        rawFolderName: "RAW drop",
        readyFolderId: "READY_id-02",
        readyFolderName: "READY out",
      }),
      { params },
    );

    expect(res.status).toBe(200); // existing row → update path
    // Both ids were resolved against Drive with the resolved token.
    expect(getValidDriveAccessTokenMock).toHaveBeenCalledWith("wf-1");
    expect(getDriveFileMetadataMock).toHaveBeenCalledTimes(2);
    expect(getDriveFileMetadataMock).toHaveBeenNthCalledWith(
      1,
      "ya29.token",
      "RAW_id-01",
    );
    expect(getDriveFileMetadataMock).toHaveBeenNthCalledWith(
      2,
      "ya29.token",
      "READY_id-02",
    );
    // Persisted payload carries the verified ids.
    const data = prismaMock.driveWatchFolder.update.mock.calls[0][0].data;
    expect(data.rawFolderId).toBe("RAW_id-01");
    expect(data.readyFolderId).toBe("READY_id-02");
    const body = await res.json();
    expect(body.readyFolderId).toBe("READY_id-02");
    expect(body.driveValidationWarning).toBeUndefined(); // clean save → no warning
  });

  it("PATCH setting readyFolderId to a valid folder writes exactly that field", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
      connectedRow({ rawFolderId: "RAW_id-01" }),
    );
    getDriveFileMetadataMock.mockResolvedValue(folderMeta());
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      connectedRow({ rawFolderId: "RAW_id-01", readyFolderId: "READY_id-02" }),
    );

    const res = await PATCH(makePatchReq({ readyFolderId: "READY_id-02" }), {
      params,
    });

    expect(res.status).toBe(200);
    expect(getDriveFileMetadataMock).toHaveBeenCalledExactlyOnceWith(
      "ya29.token",
      "READY_id-02",
    );
    expect(prismaMock.driveWatchFolder.update).toHaveBeenCalledWith({
      where: { id: "wf-1", campaignId: CAMPAIGN_ID, swelloUseAccountDefaults: null, igFacebookCrosspost: null, swelloTrialReel: null, tiktokSoundUrl: null },
      data: { readyFolderId: "READY_id-02" },
    });
    const body = await res.json();
    expect(body.driveValidationWarning).toBeUndefined();
  });

  it("PATCH clearing readyFolderId (null) skips verification entirely", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
      connectedRow({ readyFolderId: "READY_id-02" }),
    );
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      connectedRow({ readyFolderId: null }),
    );

    const res = await PATCH(makePatchReq({ readyFolderId: null }), { params });

    expect(res.status).toBe(200);
    // null = clear → no Drive round-trip at all.
    expect(getValidDriveAccessTokenMock).not.toHaveBeenCalled();
    expect(getDriveFileMetadataMock).not.toHaveBeenCalled();
    expect(prismaMock.driveWatchFolder.update).toHaveBeenCalledWith({
      where: { id: "wf-1", campaignId: CAMPAIGN_ID, swelloUseAccountDefaults: null, igFacebookCrosspost: null, swelloTrialReel: null, tiktokSoundUrl: null },
      data: { readyFolderId: null },
    });
  });
});

describe("non-folder mimeType → 422 naming the field, NO write", () => {
  it("POST rejects a readyFolderId that resolves to a FILE, not a folder", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(connectedRow());
    getDriveFileMetadataMock.mockResolvedValue(
      folderMeta({ mimeType: "video/mp4", name: "clip.mp4" }),
    );

    const res = await POST(
      makePostReq({ ...validCreateBody, readyFolderId: "READY_id-02" }),
      { params },
    );

    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error).toBe("Drive folder validation failed");
    expect(body.fieldErrors.readyFolderId.code).toBe("NOT_A_FOLDER");
    expect(body.fieldErrors.readyFolderId.message).toContain("video/mp4");
    // Hard reject → nothing persisted.
    expect(prismaMock.driveWatchFolder.create).not.toHaveBeenCalled();
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("PATCH rejects a non-folder rawFolderId and names rawFolderId, no write", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(connectedRow());
    getDriveFileMetadataMock.mockResolvedValue(
      folderMeta({ mimeType: "application/pdf" }),
    );

    const res = await PATCH(makePatchReq({ rawFolderId: "RAW_id-01" }), {
      params,
    });

    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.fieldErrors.rawFolderId.code).toBe("NOT_A_FOLDER");
    expect(body.fieldErrors.readyFolderId).toBeUndefined();
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("POST reports BOTH offending fields when both are non-folders", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(connectedRow());
    getDriveFileMetadataMock
      .mockResolvedValueOnce(folderMeta({ mimeType: "image/png" })) // rawFolderId
      .mockResolvedValueOnce(null); // readyFolderId → 404

    const res = await POST(
      makePostReq({
        ...validCreateBody,
        rawFolderId: "RAW_id-01",
        readyFolderId: "READY_id-02",
      }),
      { params },
    );

    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.fieldErrors.rawFolderId.code).toBe("NOT_A_FOLDER");
    expect(body.fieldErrors.readyFolderId.code).toBe("NOT_FOUND");
    expect(prismaMock.driveWatchFolder.create).not.toHaveBeenCalled();
  });
});

describe("Drive 404 (id does not exist) → 422, NO write", () => {
  it("POST rejects a readyFolderId Drive reports as missing", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(connectedRow());
    getDriveFileMetadataMock.mockResolvedValue(null); // 404 → null

    const res = await POST(
      makePostReq({ ...validCreateBody, readyFolderId: "READY_id-02" }),
      { params },
    );

    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.fieldErrors.readyFolderId.code).toBe("NOT_FOUND");
    expect(prismaMock.driveWatchFolder.create).not.toHaveBeenCalled();
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("POST rejects a folder that exists but is TRASHED", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(connectedRow());
    getDriveFileMetadataMock.mockResolvedValue(folderMeta({ trashed: true }));

    const res = await POST(
      makePostReq({ ...validCreateBody, readyFolderId: "READY_id-02" }),
      { params },
    );

    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.fieldErrors.readyFolderId.code).toBe("NOT_FOUND");
    expect(prismaMock.driveWatchFolder.create).not.toHaveBeenCalled();
  });
});

describe("Drive credential / network failure → FAIL OPEN (save + warning)", () => {
  it("POST: token missing (DriveNotConnectedError) → save succeeds WITH warning", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(connectedRow());
    getValidDriveAccessTokenMock.mockRejectedValue(
      new DriveNotConnectedError("no refresh token"),
    );
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      connectedRow({ readyFolderId: "READY_id-02" }),
    );

    const res = await POST(
      makePostReq({ ...validCreateBody, readyFolderId: "READY_id-02" }),
      { params },
    );

    expect(res.status).toBe(200); // NOT blocked
    // Never even tried to fetch metadata — bailed at the token step.
    expect(getDriveFileMetadataMock).not.toHaveBeenCalled();
    // The id was still persisted (fail-open on the save).
    const data = prismaMock.driveWatchFolder.update.mock.calls[0][0].data;
    expect(data.readyFolderId).toBe("READY_id-02");
    const body = await res.json();
    expect(body.driveValidationWarning).toContain("not connected");
  });

  it("POST: Drive metadata call throws (network/5xx/401) → save succeeds WITH warning", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(connectedRow());
    getDriveFileMetadataMock.mockRejectedValue(new Error("ETIMEDOUT"));
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      connectedRow({ readyFolderId: "READY_id-02" }),
    );

    const res = await POST(
      makePostReq({ ...validCreateBody, readyFolderId: "READY_id-02" }),
      { params },
    );

    expect(res.status).toBe(200);
    const data = prismaMock.driveWatchFolder.update.mock.calls[0][0].data;
    expect(data.readyFolderId).toBe("READY_id-02");
    const body = await res.json();
    expect(body.driveValidationWarning).toContain("unavailable");
    expect(body.readyFolderId).toBe("READY_id-02");
  });

  it("POST fresh link (no existing row = Drive never connected) → save + warning, no Drive calls", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(null);
    prismaMock.driveWatchFolder.create.mockResolvedValue(
      connectedRow({ readyFolderId: "READY_id-02" }),
    );

    const res = await POST(
      makePostReq({ ...validCreateBody, readyFolderId: "READY_id-02" }),
      { params },
    );

    expect(res.status).toBe(201); // create path
    // No credential row yet → verification short-circuits before any Drive call.
    expect(getValidDriveAccessTokenMock).not.toHaveBeenCalled();
    expect(getDriveFileMetadataMock).not.toHaveBeenCalled();
    const data = prismaMock.driveWatchFolder.create.mock.calls[0][0].data;
    expect(data.readyFolderId).toBe("READY_id-02");
    const body = await res.json();
    expect(body.driveValidationWarning).toContain("not connected");
  });
});

// ─── #SEC-4 — the legacy `folderId` is now existence-validated too ────────────
//
// The worker imports from `readyFolderId ?? folderId`, so when READY is absent
// the legacy `folderId` IS the effective import source. Previously it got only
// charset validation, so a nonexistent id — or a FILE id — saved cleanly and
// only failed at poll time. Now it is resolved against Drive like RAW/READY.

describe("#SEC-4 legacy folderId is existence-validated when it is the import source", () => {
  it("POST: a nonexistent folderId (Drive 404) → 422, nothing persisted", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(connectedRow());
    getDriveFileMetadataMock.mockResolvedValue(null); // 404 → null

    const res = await POST(makePostReq(validCreateBody), { params });

    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.fieldErrors.folderId.code).toBe("NOT_FOUND");
    // folderId was the id checked against Drive.
    expect(getDriveFileMetadataMock).toHaveBeenCalledWith("ya29.token", "abc123_-");
    expect(prismaMock.driveWatchFolder.create).not.toHaveBeenCalled();
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("POST: a FILE id as folderId (not-a-folder) → 422, nothing persisted", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(connectedRow());
    getDriveFileMetadataMock.mockResolvedValue(
      folderMeta({ mimeType: "video/mp4", name: "clip.mp4" }),
    );

    const res = await POST(makePostReq(validCreateBody), { params });

    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.fieldErrors.folderId.code).toBe("NOT_A_FOLDER");
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("POST: a valid folderId (real folder) saves (200 on existing row)", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(connectedRow());
    getDriveFileMetadataMock.mockResolvedValue(folderMeta({ id: "abc123_-" }));
    prismaMock.driveWatchFolder.update.mockResolvedValue(connectedRow());

    const res = await POST(makePostReq(validCreateBody), { params });

    expect(res.status).toBe(200);
    expect(getDriveFileMetadataMock).toHaveBeenCalledWith("ya29.token", "abc123_-");
    expect(prismaMock.driveWatchFolder.update).toHaveBeenCalled();
  });

  it("POST: folderId is NOT re-verified when a READY id is provided (READY wins)", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(connectedRow());
    getDriveFileMetadataMock.mockResolvedValue(folderMeta());
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      connectedRow({ readyFolderId: "READY_id-02" }),
    );

    const res = await POST(
      makePostReq({ ...validCreateBody, readyFolderId: "READY_id-02" }),
      { params },
    );

    expect(res.status).toBe(200);
    // Exactly ONE metadata call — for READY only, NOT folderId.
    expect(getDriveFileMetadataMock).toHaveBeenCalledExactlyOnceWith(
      "ya29.token",
      "READY_id-02",
    );
  });

  it("PATCH: a nonexistent folderId with no READY → 422, no write", async () => {
    // Existing row has no readyFolderId → folderId is the effective source.
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
      connectedRow({ readyFolderId: null }),
    );
    getDriveFileMetadataMock.mockResolvedValue(null); // 404

    const res = await PATCH(makePatchReq({ folderId: "new_folder-99" }), {
      params,
    });

    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.fieldErrors.folderId.code).toBe("NOT_FOUND");
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("PATCH: folderId is NOT verified when an existing READY id remains the source", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
      connectedRow({ readyFolderId: "READY_id-02" }),
    );
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      connectedRow({ readyFolderId: "READY_id-02", folderId: "new_folder-99" }),
    );

    const res = await PATCH(makePatchReq({ folderId: "new_folder-99" }), {
      params,
    });

    expect(res.status).toBe(200);
    // No metadata call — READY is still the source, folderId is not verified.
    expect(getDriveFileMetadataMock).not.toHaveBeenCalled();
  });
});

// ─── #SEC-3 — a DEFINITIVE Drive 403 is TERMINAL, not fail-open ───────────────
//
// verifyDriveFolders used to swallow EVERY getDriveFileMetadata throw as a
// transient outage. A 403 permission-denied means the connected account simply
// cannot see the folder — it will never import — so it must reject (422). Only
// 401 / 5xx / network stay fail-open (documented, intentional).

describe("#SEC-3 Drive 403 permission-denied → terminal 422", () => {
  it("POST: 403 on readyFolderId → 422, config not persisted", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(connectedRow());
    getDriveFileMetadataMock.mockRejectedValue(driveHttpError(403));

    const res = await POST(
      makePostReq({ ...validCreateBody, readyFolderId: "READY_id-02" }),
      { params },
    );

    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.fieldErrors.readyFolderId.code).toBe("PERMISSION_DENIED");
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
    expect(prismaMock.driveWatchFolder.create).not.toHaveBeenCalled();
  });

  it("POST: a 401 (token expired) STILL fails open with a warning (unchanged)", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(connectedRow());
    getDriveFileMetadataMock.mockRejectedValue(driveHttpError(401));
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      connectedRow({ readyFolderId: "READY_id-02" }),
    );

    const res = await POST(
      makePostReq({ ...validCreateBody, readyFolderId: "READY_id-02" }),
      { params },
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.driveValidationWarning).toContain("unavailable");
    expect(prismaMock.driveWatchFolder.update).toHaveBeenCalled();
  });

  it("POST: a 500 (server error) STILL fails open with a warning (unchanged)", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(connectedRow());
    getDriveFileMetadataMock.mockRejectedValue(driveHttpError(500));
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      connectedRow({ readyFolderId: "READY_id-02" }),
    );

    const res = await POST(
      makePostReq({ ...validCreateBody, readyFolderId: "READY_id-02" }),
      { params },
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.driveValidationWarning).toContain("unavailable");
  });

  it("PATCH: 403 on rawFolderId → 422, no write", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(connectedRow());
    getDriveFileMetadataMock.mockRejectedValue(driveHttpError(403));

    const res = await PATCH(makePatchReq({ rawFolderId: "RAW_id-01" }), {
      params,
    });

    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.fieldErrors.rawFolderId.code).toBe("PERMISSION_DENIED");
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });
});

// ─── #SEC-5 — validate-vs-write credential TOCTOU guard ───────────────────────
//
// A concurrent OAuth reconnect can rotate the folder's driveRefreshToken between
// the moment we validate ids against account-A's Drive and the moment we persist.
// The write is made conditional on the refresh token being unchanged; a 0-row
// miss becomes a 409 rather than persisting account-A-validated ids against
// account-B credentials. A plain token REFRESH (same refresh token) is unaffected.

describe("#SEC-5 credential swap between validate and write → 409", () => {
  it("POST: refresh token rotated mid-save (guarded update matches 0 rows) → 409, not persisted", async () => {
    // Connected row carries a refresh token → the guard pins it.
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
      connectedRow({ driveRefreshToken: "enc-refresh-A" }),
    );
    getDriveFileMetadataMock.mockResolvedValue(folderMeta());
    // The reconnect changed driveRefreshToken → the guarded update finds no row.
    prismaMock.driveWatchFolder.update.mockRejectedValue(
      Object.assign(new Error("Record to update not found."), { code: "P2025" }),
    );

    const res = await POST(
      makePostReq({ ...validCreateBody, readyFolderId: "READY_id-02" }),
      { params },
    );

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/Drive account changed/i);
    // The write was attempted with the credential guard on the where clause.
    expect(prismaMock.driveWatchFolder.update).toHaveBeenCalledWith({
      where: { id: "wf-1", campaignId: CAMPAIGN_ID, swelloUseAccountDefaults: null, igFacebookCrosspost: null, swelloTrialReel: null, tiktokSoundUrl: null, driveRefreshToken: "enc-refresh-A" },
      data: expect.objectContaining({ readyFolderId: "READY_id-02" }),
    });
  });

  it("POST: normal verified save with a refresh token persists with the guard (200)", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
      connectedRow({ driveRefreshToken: "enc-refresh-A" }),
    );
    getDriveFileMetadataMock.mockResolvedValue(folderMeta());
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      connectedRow({
        driveRefreshToken: "enc-refresh-A",
        readyFolderId: "READY_id-02",
      }),
    );

    const res = await POST(
      makePostReq({ ...validCreateBody, readyFolderId: "READY_id-02" }),
      { params },
    );

    expect(res.status).toBe(200);
    expect(prismaMock.driveWatchFolder.update).toHaveBeenCalledWith({
      where: { id: "wf-1", campaignId: CAMPAIGN_ID, swelloUseAccountDefaults: null, igFacebookCrosspost: null, swelloTrialReel: null, tiktokSoundUrl: null, driveRefreshToken: "enc-refresh-A" },
      data: expect.objectContaining({ readyFolderId: "READY_id-02" }),
    });
  });

  it("PATCH: refresh token rotated mid-save → 409, not persisted", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
      connectedRow({ driveRefreshToken: "enc-refresh-A" }),
    );
    getDriveFileMetadataMock.mockResolvedValue(folderMeta());
    prismaMock.driveWatchFolder.update.mockRejectedValue(
      Object.assign(new Error("Record to update not found."), { code: "P2025" }),
    );

    const res = await PATCH(makePatchReq({ readyFolderId: "READY_id-02" }), {
      params,
    });

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/Drive account changed/i);
  });

  it("fail-open save (no verification) is NOT guarded — plain where, no false 409", async () => {
    // No credential resolves (DriveNotConnected) → verified:false → no guard,
    // even though the row has a refresh token.
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
      connectedRow({ driveRefreshToken: "enc-refresh-A" }),
    );
    getValidDriveAccessTokenMock.mockRejectedValue(
      new DriveNotConnectedError("no refresh token usable"),
    );
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      connectedRow({ readyFolderId: "READY_id-02" }),
    );

    const res = await PATCH(makePatchReq({ readyFolderId: "READY_id-02" }), {
      params,
    });

    expect(res.status).toBe(200);
    // Plain where — the driveRefreshToken guard is absent on an unverified save.
    expect(prismaMock.driveWatchFolder.update).toHaveBeenCalledWith({
      where: { id: "wf-1", campaignId: CAMPAIGN_ID, swelloUseAccountDefaults: null, igFacebookCrosspost: null, swelloTrialReel: null, tiktokSoundUrl: null },
      data: { readyFolderId: "READY_id-02" },
    });
  });
});
