/**
 * raw-guard R2 — write-time enforcement that the READY import folder never
 * ALIASES the main (`folderId`) or RAW (`rawFolderId`) folder. Both aliases let
 * the worker auto-import unedited footage, so the write is rejected 422 with a
 * field-level message and NOTHING is persisted.
 *
 * The check runs on the EFFECTIVE post-merge values: a PATCH that sets ONLY
 * readyFolderId to the already-STORED folderId/rawFolderId (never sending them
 * in the body) is the body-only-validation hole and must still be rejected.
 *
 * Honest mocks: getValidDriveAccessToken + getDriveFileMetadata are the two leaf
 * Drive calls; the REAL route orchestration + zod + prisma-write shaping run so
 * we assert the ACTUAL status codes and that NO write happened on rejection.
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
    driveRefreshToken: "enc-refresh",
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

function expectNoWrite() {
  expect(prismaMock.driveWatchFolder.create).not.toHaveBeenCalled();
  expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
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
  prismaMock.connectedAccount.findMany.mockImplementation(
    // The route selects `userId` too, so it can tell a FOREIGN account
    // (reject) from a GHOST id with no row at all (prune) — see
    // lib/drive/post-to-account-ids.ts. Echo the caller as the owner.
    async ({ where }: { where: { id: { in: string[] } } }) =>
      where.id.in.map((id) => ({ id, userId: USER_ID })),
  );
  // Verification succeeds by default (a real, accessible folder) so a
  // legitimate write reaches prisma.
  getValidDriveAccessTokenMock.mockResolvedValue("access-token");
  getDriveFileMetadataMock.mockResolvedValue({
    mimeType: FOLDER_MIME,
    trashed: false,
  });
});

describe("POST rejects a READY folder that aliases RAW or the main folder", () => {
  it("readyFolderId === rawFolderId → 422 READY_ALIASES_RAW, NO row created", async () => {
    // No existing row → create path.
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(null);
    const res = await POST(
      makePostReq({
        ...validCreateBody,
        rawFolderId: "RAW_id-01",
        readyFolderId: "RAW_id-01",
      }),
      { params },
    );
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.fieldErrors.readyFolderId.code).toBe("READY_ALIASES_RAW");
    expectNoWrite();
  });

  it("readyFolderId === folderId → 422 READY_ALIASES_MAIN, NO row created", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(null);
    const res = await POST(
      makePostReq({ ...validCreateBody, readyFolderId: "abc123_-" }),
      { params },
    );
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.fieldErrors.readyFolderId.code).toBe("READY_ALIASES_MAIN");
    expectNoWrite();
  });

  it("POST onto an existing row: body readyFolderId === STORED rawFolderId → 422, no write", async () => {
    // The body omits rawFolderId; the effective value must merge from the row.
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
      connectedRow({ rawFolderId: "RAW_id-01" }),
    );
    const res = await POST(
      makePostReq({ ...validCreateBody, readyFolderId: "RAW_id-01" }),
      { params },
    );
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.fieldErrors.readyFolderId.code).toBe("READY_ALIASES_RAW");
    expectNoWrite();
  });

  it("distinct folders → NOT rejected by the raw-guard (create proceeds)", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(null);
    prismaMock.driveWatchFolder.create.mockResolvedValue(
      connectedRow({ rawFolderId: "RAW_id-01", readyFolderId: "READY_id-02" }),
    );
    const res = await POST(
      makePostReq({
        ...validCreateBody,
        rawFolderId: "RAW_id-01",
        readyFolderId: "READY_id-02",
      }),
      { params },
    );
    expect(res.status).toBe(201);
    expect(prismaMock.driveWatchFolder.create).toHaveBeenCalledTimes(1);
  });
});

describe("PATCH enforces the invariant on EFFECTIVE post-merge values", () => {
  it("body-only hole: sets ONLY readyFolderId to the already-STORED folderId → 422, no write", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
      connectedRow({ folderId: "abc123_-", rawFolderId: null, readyFolderId: null }),
    );
    // Mock update so that if the merge guard is ever removed the write would
    // succeed (200) — this test then fails on the status assertion, not a crash.
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      connectedRow({ readyFolderId: "abc123_-" }),
    );
    const res = await PATCH(makePatchReq({ readyFolderId: "abc123_-" }), { params });
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.fieldErrors.readyFolderId.code).toBe("READY_ALIASES_MAIN");
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("body-only hole: sets ONLY readyFolderId to the already-STORED rawFolderId → 422, no write", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
      connectedRow({ folderId: "abc123_-", rawFolderId: "RAW_id-01", readyFolderId: null }),
    );
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      connectedRow({ readyFolderId: "RAW_id-01" }),
    );
    const res = await PATCH(makePatchReq({ readyFolderId: "RAW_id-01" }), { params });
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.fieldErrors.readyFolderId.code).toBe("READY_ALIASES_RAW");
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("legitimate PATCH with distinct folders → 200 and the row updates", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
      connectedRow({
        folderId: "abc123_-",
        rawFolderId: "RAW_id-01",
        readyFolderId: "OLD_ready",
      }),
    );
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      connectedRow({
        folderId: "abc123_-",
        rawFolderId: "RAW_id-01",
        readyFolderId: "NEW_ready",
      }),
    );
    const res = await PATCH(makePatchReq({ readyFolderId: "NEW_ready" }), { params });
    expect(res.status).toBe(200);
    expect(prismaMock.driveWatchFolder.update).toHaveBeenCalledTimes(1);
    const call = prismaMock.driveWatchFolder.update.mock.calls[0][0];
    expect(call.data.readyFolderId).toBe("NEW_ready");
    const body = await res.json();
    expect(body.readyFolderId).toBe("NEW_ready");
  });
});
