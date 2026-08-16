/**
 * Inc 9 (test-author, area=panel) — ADVERSARIAL tests for the ULTRA
 * rawFolderId/readyFolderId write path on /api/campaigns/[id]/drive-watch.
 *
 * Focus: garbage inputs are rejected 400 with NO DB write (charset pin,
 * empty strings, wrong types), valid ids persist with EXACT payloads,
 * a PATCH touching only one field leaves the other untouched (partial-update
 * contract), the POST-onto-existing-row path also persists the fields, and
 * cross-tenant ownership (another user's campaign) 404s before any write.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const {
  requireSessionMock,
  requireProUserMock,
  resolveActingUserIdMock,
  prismaMock,
} = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  requireProUserMock: vi.fn(),
  resolveActingUserIdMock: vi.fn(),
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
}));

vi.mock("@/lib/session", () => ({ requireSession: requireSessionMock }));
vi.mock("@/lib/plan", () => ({ requireSoftwareFeatureUser: requireProUserMock }));
vi.mock("@/lib/community", () => ({
  resolveActingUserId: resolveActingUserIdMock,
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { POST, PATCH } from "@/app/api/campaigns/[id]/drive-watch/route";

const USER_ID = "user-1";
const CAMPAIGN_ID = "camp-1";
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

/** Full DriveWatchFolder row (everything sanitizeWatchFolder consumes). */
function fullRow(overrides: Record<string, unknown> = {}) {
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
    driveTokenExpiry: null,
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
  // #SEC-1 ownership check defaults to all-owned (echo one row per requested id).
  prismaMock.connectedAccount.findMany.mockImplementation(
    // The route selects `userId` too, so it can tell a FOREIGN account
    // (reject) from a GHOST id with no row at all (prune) — see
    // lib/drive/post-to-account-ids.ts. Echo the caller as the owner.
    async ({ where }: { where: { id: { in: string[] } } }) =>
      where.id.in.map((id) => ({ id, userId: USER_ID })),
  );
});

describe("garbage folder ids are rejected 400 with NO DB write", () => {
  const GARBAGE_IDS = [
    "id with spaces",
    "abc'); trashed=true--",
    "https://drive.google.com/drive/folders/abc123",
    "abc/../etc",
    "", // empty string fails min(1)
  ];

  for (const bad of GARBAGE_IDS) {
    it(`POST rejects readyFolderId=${JSON.stringify(bad)}`, async () => {
      prismaMock.driveWatchFolder.findUnique.mockResolvedValue(null);
      const res = await POST(
        makePostReq({ ...validCreateBody, readyFolderId: bad }),
        { params },
      );
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("Invalid input");
      expect(prismaMock.driveWatchFolder.create).not.toHaveBeenCalled();
      expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
    });

    it(`PATCH rejects rawFolderId=${JSON.stringify(bad)}`, async () => {
      prismaMock.driveWatchFolder.findUnique.mockResolvedValue(fullRow());
      const res = await PATCH(makePatchReq({ rawFolderId: bad }), { params });
      expect(res.status).toBe(400);
      expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
    });
  }

  it("POST rejects a non-string readyFolderId (number) — 400, no write", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(null);
    const res = await POST(
      makePostReq({ ...validCreateBody, readyFolderId: 12345 }),
      { params },
    );
    expect(res.status).toBe(400);
    expect(prismaMock.driveWatchFolder.create).not.toHaveBeenCalled();
  });

  it("PATCH rejects an empty rawFolderName — 400, no write", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(fullRow());
    const res = await PATCH(makePatchReq({ rawFolderName: "" }), { params });
    expect(res.status).toBe(400);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("POST rejects rawFolderId: null (create is optional-only, null is PATCH-clear semantics)", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(null);
    const res = await POST(
      makePostReq({ ...validCreateBody, rawFolderId: null }),
      { params },
    );
    expect(res.status).toBe(400);
    expect(prismaMock.driveWatchFolder.create).not.toHaveBeenCalled();
  });
});

describe("valid ULTRA folder ids persist with exact payloads", () => {
  it("POST (fresh link) writes both ids + names into create data and echoes them", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(null);
    prismaMock.driveWatchFolder.create.mockResolvedValue(
      fullRow({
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
    expect(res.status).toBe(201);
    const data = prismaMock.driveWatchFolder.create.mock.calls[0][0].data;
    expect(data.rawFolderId).toBe("RAW_id-01");
    expect(data.rawFolderName).toBe("RAW drop");
    expect(data.readyFolderId).toBe("READY_id-02");
    expect(data.readyFolderName).toBe("READY out");
    const body = await res.json();
    expect(body.rawFolderId).toBe("RAW_id-01");
    expect(body.readyFolderId).toBe("READY_id-02");
  });

  it("POST onto an EXISTING row (re-link path) persists the ultra fields via update", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(fullRow());
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      fullRow({ readyFolderId: "READY_id-02", readyFolderName: "READY out" }),
    );

    const res = await POST(
      makePostReq({
        ...validCreateBody,
        readyFolderId: "READY_id-02",
        readyFolderName: "READY out",
      }),
      { params },
    );
    expect(res.status).toBe(200); // update path, not create
    expect(prismaMock.driveWatchFolder.create).not.toHaveBeenCalled();
    expect(prismaMock.driveWatchFolder.update).toHaveBeenCalledWith({
      where: { campaignId: CAMPAIGN_ID },
      data: expect.objectContaining({
        readyFolderId: "READY_id-02",
        readyFolderName: "READY out",
      }),
    });
    const body = await res.json();
    expect(body.readyFolderId).toBe("READY_id-02");
  });

  it("PATCH touching ONLY readyFolderId sends exactly that field (rawFolderId untouched)", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
      fullRow({ rawFolderId: "RAW_id-01" }),
    );
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      fullRow({ rawFolderId: "RAW_id-01", readyFolderId: "READY_id-02" }),
    );

    const res = await PATCH(makePatchReq({ readyFolderId: "READY_id-02" }), {
      params,
    });
    expect(res.status).toBe(200);
    // EXACT data payload: only the provided field, so the existing
    // rawFolderId is preserved by the partial-update semantics.
    expect(prismaMock.driveWatchFolder.update).toHaveBeenCalledWith({
      where: { campaignId: CAMPAIGN_ID },
      data: { readyFolderId: "READY_id-02" },
    });
    const body = await res.json();
    expect(body.rawFolderId).toBe("RAW_id-01");
    expect(body.readyFolderId).toBe("READY_id-02");
  });

  it("PATCH null clears exactly the nulled field (mixed set + clear)", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
      fullRow({ rawFolderId: "RAW_id-01", readyFolderId: "READY_id-02" }),
    );
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      fullRow({ rawFolderId: "RAW_new-03", readyFolderId: null }),
    );

    const res = await PATCH(
      makePatchReq({ rawFolderId: "RAW_new-03", readyFolderId: null }),
      { params },
    );
    expect(res.status).toBe(200);
    expect(prismaMock.driveWatchFolder.update).toHaveBeenCalledWith({
      where: { campaignId: CAMPAIGN_ID },
      data: { rawFolderId: "RAW_new-03", readyFolderId: null },
    });
  });

  it("POST omitting the ultra fields writes NEITHER column (classic setups untouched)", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(null);
    prismaMock.driveWatchFolder.create.mockResolvedValue(fullRow());

    const res = await POST(makePostReq(validCreateBody), { params });
    expect(res.status).toBe(201);
    const data = prismaMock.driveWatchFolder.create.mock.calls[0][0].data;
    for (const key of [
      "rawFolderId",
      "rawFolderName",
      "readyFolderId",
      "readyFolderName",
    ]) {
      expect(key in data).toBe(false);
    }
  });
});

describe("cross-tenant ownership (IDOR)", () => {
  it("POST on another user's campaign → 404, ownership query pins userId, no write", async () => {
    prismaMock.campaign.findFirst.mockResolvedValue(null); // not owned
    const res = await POST(
      makePostReq({ ...validCreateBody, readyFolderId: "READY_id-02" }),
      { params },
    );
    expect(res.status).toBe(404);
    expect(prismaMock.campaign.findFirst).toHaveBeenCalledWith({
      where: { id: CAMPAIGN_ID, userId: USER_ID, archivedAt: null },
    });
    expect(prismaMock.driveWatchFolder.create).not.toHaveBeenCalled();
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("PATCH on another user's campaign → 404 before reading the folder row, no write", async () => {
    prismaMock.campaign.findFirst.mockResolvedValue(null);
    const res = await PATCH(makePatchReq({ readyFolderId: "READY_id-02" }), {
      params,
    });
    expect(res.status).toBe(404);
    expect(prismaMock.campaign.findFirst).toHaveBeenCalledWith({
      where: { id: CAMPAIGN_ID, userId: USER_ID },
    });
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("PATCH by a Free user → 403 before any DB access at all", async () => {
    requireProUserMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Pro only" }, { status: 403 }),
    });
    const res = await PATCH(makePatchReq({ readyFolderId: "READY_id-02" }), {
      params,
    });
    expect(res.status).toBe(403);
    expect(prismaMock.campaign.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.driveWatchFolder.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });
});
