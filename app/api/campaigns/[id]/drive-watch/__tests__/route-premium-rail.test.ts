/**
 * Drive-watch no longer accepts or persists folder premiumRail.
 *
 * Campaign owns the rail. Leftover folder `false` is ignored by the worker
 * on new rows. This route used to be a second switch; that switch is dead.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { requireProUserMock, prismaMock, verifyDriveFoldersMock } = vi.hoisted(
  () => ({
    requireProUserMock: vi.fn(),
    verifyDriveFoldersMock: vi.fn(),
    prismaMock: {
      campaign: { findFirst: vi.fn() },
      connectedAccount: { findMany: vi.fn() },
      driveWatchFolder: {
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
      },
    },
  }),
);

vi.mock("@/lib/plan", () => ({ requireSoftwareFeatureUser: requireProUserMock }));
vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/drive/watch-folder-validation", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/drive/watch-folder-validation")>();
  return { ...actual, verifyDriveFolders: verifyDriveFoldersMock };
});

import { POST, PATCH } from "@/app/api/campaigns/[id]/drive-watch/route";

const USER_ID = "user-1";
const CAMPAIGN_ID = "camp-1";
const params = Promise.resolve({ id: CAMPAIGN_ID });

function patchReq(body: unknown): NextRequest {
  return new NextRequest(
    `http://localhost/api/campaigns/${CAMPAIGN_ID}/drive-watch`,
    {
      method: "PATCH",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    },
  );
}

function postReq(body: unknown): NextRequest {
  return new NextRequest(
    `http://localhost/api/campaigns/${CAMPAIGN_ID}/drive-watch`,
    {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    },
  );
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "wf-1",
    userId: USER_ID,
    campaignId: CAMPAIGN_ID,
    folderId: "legit-folder-id",
    folderName: "Client Videos",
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
    premiumRail: false,
    postToAccountIds: [],
    driveAccessToken: "enc-a",
    driveRefreshToken: "enc-r",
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

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  requireProUserMock.mockResolvedValue({ userId: USER_ID, error: null });
  prismaMock.campaign.findFirst.mockResolvedValue({
    id: CAMPAIGN_ID,
    userId: USER_ID,
    brandId: null,
    archivedAt: null,
  });
  prismaMock.driveWatchFolder.findUnique.mockResolvedValue(row());
  prismaMock.driveWatchFolder.update.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => row(data),
  );
  prismaMock.driveWatchFolder.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => row(data),
  );
  prismaMock.connectedAccount.findMany.mockImplementation(
    async ({ where }: { where: { id: { in: string[] } } }) =>
      where.id.in.map((id) => ({ id, userId: USER_ID })),
  );
  verifyDriveFoldersMock.mockResolvedValue({
    ok: true,
    warning: null,
    verified: false,
  });
});

function patchWritten(): Record<string, unknown> | null {
  const call = prismaMock.driveWatchFolder.update.mock.calls[0];
  return call ? (call[0] as { data: Record<string, unknown> }).data : null;
}

function postWritten(): Record<string, unknown> | null {
  const create = prismaMock.driveWatchFolder.create.mock.calls[0];
  if (create) return (create[0] as { data: Record<string, unknown> }).data;
  const update = prismaMock.driveWatchFolder.update.mock.calls[0];
  return update ? (update[0] as { data: Record<string, unknown> }).data : null;
}

describe("PATCH drive-watch — folder premiumRail is ignored", () => {
  it("does not persist an explicit boosted choice", async () => {
    const res = await PATCH(patchReq({ premiumRail: true, autoApprove: false }), {
      params,
    });
    expect(res.status).toBe(200);
    expect(Object.hasOwn(patchWritten()!, "premiumRail")).toBe(false);
  });

  it("does not persist leftover false", async () => {
    const res = await PATCH(patchReq({ premiumRail: false, autoApprove: true }), {
      params,
    });
    expect(res.status).toBe(200);
    expect(Object.hasOwn(patchWritten()!, "premiumRail")).toBe(false);
  });

  it("does not persist an explicit null", async () => {
    const res = await PATCH(patchReq({ premiumRail: null, autoApprove: true }), {
      params,
    });
    expect(res.status).toBe(200);
    expect(Object.hasOwn(patchWritten()!, "premiumRail")).toBe(false);
  });

  it("does not 400 a leftover client that still sends the field", async () => {
    const res = await PATCH(patchReq({ premiumRail: "yes", autoApprove: true }), {
      params,
    });
    expect(res.status).toBe(200);
    expect(prismaMock.driveWatchFolder.update).toHaveBeenCalled();
    expect(Object.hasOwn(patchWritten()!, "premiumRail")).toBe(false);
  });

  it("does not return folder premiumRail as a writable control", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
      row({ premiumRail: false }),
    );
    const res = await PATCH(patchReq({ autoApprove: false }), { params });
    const body = (await res.json()) as { watchFolder?: Record<string, unknown> };
    const shaped = body.watchFolder ?? (body as Record<string, unknown>);
    expect(Object.hasOwn(shaped, "premiumRail")).toBe(false);
  });
});

describe("POST drive-watch — folder premiumRail is ignored", () => {
  const createBody = {
    folderId: "legit-folder-id",
    folderName: "Client Videos",
    postToAccountIds: ["acct-1"],
    premiumRail: false,
  };

  it("does not persist folder premiumRail on create", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(null);
    const res = await POST(postReq(createBody), { params });
    expect(res.status).toBe(201);
    expect(Object.hasOwn(postWritten()!, "premiumRail")).toBe(false);
  });

  it("does not persist folder premiumRail on POST upsert", async () => {
    const res = await POST(postReq({ ...createBody, premiumRail: true }), {
      params,
    });
    expect([200, 201]).toContain(res.status);
    expect(Object.hasOwn(postWritten()!, "premiumRail")).toBe(false);
  });
});
