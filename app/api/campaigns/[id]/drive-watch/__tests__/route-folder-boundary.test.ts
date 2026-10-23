/**
 * Boundary-validation regression tests for the 2026-07-11 alert-storm
 * incident: two DriveWatchFolder rows in production carry `folderId: ""`,
 * `folderName: ""`, `isActive: true` — the OAuth callback's stub-row shape
 * (app/api/oauth/google-drive/callback/route.ts creates `folderId: ""`,
 * `isActive: false` before a folder is picked) flipped active with NO folder
 * ever selected. The worker then fails closed on EVERY ~2 min poll and floods
 * DRIVE_READY_FOLDER_MISSING with a blank message (resolver drift — covered
 * separately in lib/drive/__tests__/va-working-hours.test.ts).
 *
 * The reactivation path is intentional (lib/drive/demote-ultra-folders.ts's
 * docblock): PATCH accepts `{ isActive: true }` alone, with no folder
 * re-verification, so a legitimately-configured row can be paused/resumed
 * with one field. The gap this suite locks down: that same bare PATCH must
 * be REJECTED when it would activate a row that has NO usable folder id at
 * all (no RAW/READY two-folder config AND a blank/whitespace-only legacy
 * folderId) — see the PATCH handler's "BOUNDARY" comment.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { requireProUserMock, prismaMock } = vi.hoisted(() => ({
  requireProUserMock: vi.fn(),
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
}));

vi.mock("@/lib/plan", () => ({ requireSoftwareFeatureUser: requireProUserMock }));
vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { POST, PATCH } from "@/app/api/campaigns/[id]/drive-watch/route";

const USER_ID = "user-1";
const CAMPAIGN_ID = "camp-1";
const params = Promise.resolve({ id: CAMPAIGN_ID });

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

/** The exact prod-corrupt row shape: OAuth stub never given a folder. */
function stubRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "wf-corrupt-1",
    userId: USER_ID,
    campaignId: CAMPAIGN_ID,
    folderId: "",
    folderName: "",
    rawFolderId: null,
    rawFolderName: null,
    readyFolderId: null,
    readyFolderName: null,
    lastCheckedAt: null,
    isActive: false,
    scheduleInterval: null,
    scheduleStartTime: null,
    customTimes: null,
    timezone: null,
    autoApprove: true,
    postToAccountIds: [],
    driveAccessToken: "encrypted-access",
    driveRefreshToken: "encrypted-refresh",
    driveTokenExpiry: new Date(Date.now() + 3600_000),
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

/** A legitimately configured row (valid folderId already persisted). */
function configuredRow(overrides: Record<string, unknown> = {}) {
  return stubRow({
    folderId: "legit-folder-id",
    folderName: "Client Videos",
    isActive: true,
    postToAccountIds: ["acct-1"],
    ...overrides,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.driveWatchFolder.findMany.mockImplementation(async (args) => {
    const folder = await prismaMock.driveWatchFolder.findUnique(args);
    return folder ? [folder] : [];
  });
  requireProUserMock.mockResolvedValue({ userId: USER_ID, error: null });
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
});

describe("PATCH — cannot activate a folder-less watch row (the actual prod-corruption path)", () => {
  it("rejects { isActive: true } alone on the OAuth-stub shape (folderId '') — 400, no write", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(stubRow());

    const res = await PATCH(makePatchReq({ isActive: true }), { params });

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/no drive folder has been selected/i);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("rejects activation when the existing folderId is whitespace-only", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
      stubRow({ folderId: "   " }),
    );

    const res = await PATCH(makePatchReq({ isActive: true }), { params });

    expect(res.status).toBe(400);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("rejects activation bundled with other unrelated fields (e.g. autoApprove) — still no write", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(stubRow());

    const res = await PATCH(
      makePatchReq({ isActive: true, autoApprove: false }),
      { params },
    );

    expect(res.status).toBe(400);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("REGRESSION: a legitimately configured row can still be paused and resumed", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
      configuredRow({ isActive: true }),
    );
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      configuredRow({ isActive: false }),
    );

    const res = await PATCH(makePatchReq({ isActive: false }), { params });

    expect(res.status).toBe(200);
    expect(prismaMock.driveWatchFolder.update).toHaveBeenCalledWith({
      where: { id: "wf-corrupt-1", campaignId: CAMPAIGN_ID, swelloUseAccountDefaults: null, igFacebookCrosspost: null, swelloTrialReel: null, tiktokSoundUrl: null },
      data: { isActive: false },
    });
  });

  it("REGRESSION: resuming a legitimately configured (paused) row still succeeds — no false positive", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
      configuredRow({ isActive: false }),
    );
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      configuredRow({ isActive: true }),
    );

    const res = await PATCH(makePatchReq({ isActive: true }), { params });

    expect(res.status).toBe(200);
    expect(prismaMock.driveWatchFolder.update).toHaveBeenCalledWith({
      where: { id: "wf-corrupt-1", campaignId: CAMPAIGN_ID, swelloUseAccountDefaults: null, igFacebookCrosspost: null, swelloTrialReel: null, tiktokSoundUrl: null },
      data: { isActive: true },
    });
  });

  it("allows activation when readyFolderId already covers the gap (rawFolderId set, readyFolderId set, legacy folderId blank)", async () => {
    // ULTRA-style two-folder row that never had a legacy folderId picked but
    // DOES have a real READY folder configured — must not be false-positived
    // by the boundary check (it only fires when NO folder id is usable at all).
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
      stubRow({
        rawFolderId: "raw-id",
        readyFolderId: "ready-id",
        isActive: false,
      }),
    );
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      stubRow({ rawFolderId: "raw-id", readyFolderId: "ready-id", isActive: true }),
    );

    const res = await PATCH(makePatchReq({ isActive: true }), { params });

    expect(res.status).toBe(200);
    expect(prismaMock.driveWatchFolder.update).toHaveBeenCalled();
  });
});

describe("PATCH — folderId boundary validation at the schema layer", () => {
  it("rejects folderId: '' (400, no write)", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(configuredRow());

    const res = await PATCH(makePatchReq({ folderId: "" }), { params });

    expect(res.status).toBe(400);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("rejects folderId: '   ' (whitespace-only — 400, no write)", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(configuredRow());

    const res = await PATCH(makePatchReq({ folderId: "   " }), { params });

    expect(res.status).toBe(400);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("UPDATE-PATH: cannot blank a previously-valid folderId (folderId: '' on a configured row is rejected, original value untouched)", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
      configuredRow({ folderId: "was-already-valid" }),
    );

    const res = await PATCH(
      makePatchReq({ folderId: "", folderName: "New name" }),
      { params },
    );

    expect(res.status).toBe(400);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("omitting folderId entirely is a normal partial update (missing != rejected on PATCH — partial-update semantics)", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(configuredRow());
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      configuredRow({ timezone: "America/Chicago" }),
    );

    const res = await PATCH(
      makePatchReq({ timezone: "America/Chicago" }),
      { params },
    );

    expect(res.status).toBe(200);
    expect(prismaMock.driveWatchFolder.update).toHaveBeenCalledWith({
      where: { id: "wf-corrupt-1", campaignId: CAMPAIGN_ID, swelloUseAccountDefaults: null, igFacebookCrosspost: null, swelloTrialReel: null, tiktokSoundUrl: null },
      data: { timezone: "America/Chicago" },
    });
  });

  it("a valid new folderId passes and IS persisted", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(configuredRow());
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      configuredRow({ folderId: "new-valid-id" }),
    );

    const res = await PATCH(
      makePatchReq({ folderId: "new-valid-id" }),
      { params },
    );

    expect(res.status).toBe(200);
    expect(prismaMock.driveWatchFolder.update).toHaveBeenCalledWith({
      where: { id: "wf-corrupt-1", campaignId: CAMPAIGN_ID, swelloUseAccountDefaults: null, igFacebookCrosspost: null, swelloTrialReel: null, tiktokSoundUrl: null },
      data: { folderId: "new-valid-id" },
    });
  });

  it("rejects folderName: '   ' (whitespace-only display name — 400, no write)", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(configuredRow());

    const res = await PATCH(makePatchReq({ folderName: "   " }), { params });

    expect(res.status).toBe(400);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });
});

describe("POST — folderId/folderName boundary validation (create path)", () => {
  const baseBody = {
    folderId: "abc123_-",
    folderName: "My Folder",
    postToAccountIds: ["acct-1"],
  };

  beforeEach(() => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(null);
  });

  it("rejects folderId: '' (400, no create)", async () => {
    const res = await POST(makePostReq({ ...baseBody, folderId: "" }), {
      params,
    });
    expect(res.status).toBe(400);
    expect(prismaMock.driveWatchFolder.create).not.toHaveBeenCalled();
  });

  it("rejects folderId: '   ' (whitespace-only — 400, no create)", async () => {
    const res = await POST(makePostReq({ ...baseBody, folderId: "   " }), {
      params,
    });
    expect(res.status).toBe(400);
    expect(prismaMock.driveWatchFolder.create).not.toHaveBeenCalled();
  });

  it("rejects a request with folderId entirely missing (400, no create)", async () => {
    const { folderId: _drop, ...withoutFolderId } = baseBody;
    const res = await POST(makePostReq(withoutFolderId), { params });
    expect(res.status).toBe(400);
    expect(prismaMock.driveWatchFolder.create).not.toHaveBeenCalled();
  });

  it("rejects folderName: '   ' (whitespace-only — 400, no create)", async () => {
    const res = await POST(
      makePostReq({ ...baseBody, folderName: "   " }),
      { params },
    );
    expect(res.status).toBe(400);
    expect(prismaMock.driveWatchFolder.create).not.toHaveBeenCalled();
  });

  it("a fully valid body passes and creates the row", async () => {
    prismaMock.driveWatchFolder.create.mockResolvedValue(configuredRow());
    const res = await POST(makePostReq(baseBody), { params });
    expect(res.status).toBe(201);
    expect(prismaMock.driveWatchFolder.create).toHaveBeenCalled();
  });
});
