/**
 * Security regression tests for the Drive watch-folder route.
 *
 * Findings (Codex):
 *   1. POST accepted an ARCHIVED campaign as a watch-folder target — archived
 *      campaigns are excluded from the plan count, so auto-importing posts into
 *      one bypasses the plan limit. POST must reject archived campaigns.
 *   2. PATCH used requireSession (not Pro-gated) even though Drive auto-import
 *      is Pro-marketed. PATCH must reject a Free user with 403.
 *
 * DELETE stays session-only (intentional downgrade cleanup) — covered here too.
 *
 * Also covers the folder-level Instagram Trial Reel default (igTrialReelType):
 * POST/PATCH round trip incl. the null "clear back to normal reels" path and
 * enum rejection — the drive-watch worker stamps this value onto every
 * auto-imported video's INSTAGRAM PostTargets.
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
      findMany: vi.fn(), findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    // DELETE runs in a transaction: lock, release the folder's rows, delete.
    scheduledPost: { updateMany: vi.fn() },
    $queryRaw: vi.fn(async () => []),
    $transaction: vi.fn(),
  },
}));
prismaMock.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(prismaMock));

vi.mock("@/lib/session", () => ({ requireSession: requireSessionMock }));
vi.mock("@/lib/plan", () => ({ requireSoftwareFeatureUser: requireProUserMock }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: resolveActingUserIdMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { POST, PATCH, DELETE } from "@/app/api/campaigns/[id]/drive-watch/route";

const USER_ID = "user-1";
const CAMPAIGN_ID = "camp-1";

const params = Promise.resolve({ id: CAMPAIGN_ID });

function makeReq(body: unknown): NextRequest {
  return new NextRequest(
    `http://localhost/api/campaigns/${CAMPAIGN_ID}/drive-watch`,
    {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    },
  );
}

const validCreateBody = {
  folderId: "abc123_-",
  folderName: "My Folder",
  postToAccountIds: ["acct-1"],
};

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.driveWatchFolder.findMany.mockImplementation(async (args) => {
    const folder = await prismaMock.driveWatchFolder.findUnique(args);
    return folder ? [folder] : [];
  });
  requireProUserMock.mockResolvedValue({ userId: USER_ID, error: null });
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
  resolveActingUserIdMock.mockResolvedValue({ actingUserId: USER_ID, error: null });
  // Default #SEC-1 ownership check: every requested account id exists and is
  // owned by the caller (echo one row per requested id). The lookup is NOT
  // userId-filtered any more — the route selects `userId` so it can tell a
  // FOREIGN row (reject) apart from a GHOST id with no row at all (prune), so
  // the mock must return that column. Foreign/ghost tests override this.
  prismaMock.connectedAccount.findMany.mockImplementation(
    async ({ where }: { where: { id: { in: string[] } } }) =>
      where.id.in.map((id) => ({ id, userId: USER_ID })),
  );
});

describe("POST /api/campaigns/[id]/drive-watch — Pro gate + archived target", () => {
  it("returns 403 for a Free user (Pro-gated before any work)", async () => {
    requireProUserMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Pro only" }, { status: 403 }),
    });
    const res = await POST(makeReq(validCreateBody), { params });
    expect(res.status).toBe(403);
    // Gate runs before the campaign lookup / any DB work.
    expect(prismaMock.campaign.findFirst).not.toHaveBeenCalled();
  });

  it("rejects linking a watch folder to an ARCHIVED campaign (404)", async () => {
    // verifyActiveCampaignOwnership filters archivedAt: null → archived row
    // is not found.
    prismaMock.campaign.findFirst.mockResolvedValue(null);

    const res = await POST(makeReq(validCreateBody), { params });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toMatch(/UGC Deal not found/i);
    // The ownership lookup reads plannableCampaignWhere — the SAME row set the
    // creator's UGC Deal pickers are built from — so it is scoped with
    // archivedAt: null AND isMaster: false, not a hand-written filter.
    expect(prismaMock.campaign.findFirst).toHaveBeenCalledWith({
      where: {
        id: CAMPAIGN_ID,
        userId: USER_ID,
        isMaster: false,
        archivedAt: null,
      },
    });
    // No watch folder is created/updated for an archived campaign.
    expect(prismaMock.driveWatchFolder.create).not.toHaveBeenCalled();
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("links a watch folder to an ACTIVE campaign (201)", async () => {
    prismaMock.campaign.findFirst.mockResolvedValue({
      id: CAMPAIGN_ID,
      userId: USER_ID,
      archivedAt: null,
    });
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(null);
    prismaMock.driveWatchFolder.create.mockResolvedValue({
      id: "wf-1",
      campaignId: CAMPAIGN_ID,
      folderId: "abc123_-",
      folderName: "My Folder",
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
      tiktokAllowDuet: true,
      tiktokAllowStitch: true,
      tiktokIsBrandOrganic: false,
      tiktokIsBrandedContent: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const res = await POST(makeReq(validCreateBody), { params });
    expect(res.status).toBe(201);
    expect(prismaMock.driveWatchFolder.create).toHaveBeenCalled();
  });
});

// ─── task #75 D5: org-root program campaign must not become an auto-import ────
// target. Linking (POST) or reactivating (PATCH) a watch folder onto the org's
// ROOT program campaign (userId === brandId) would let the poller mint
// self-payment posts. The ownership lookup still MATCHES that row for an
// isCreatorEnabled brand owner, so the route must fail closed with a neutral 404.

describe("task #75 — org-root campaign rejected as a watch-folder target", () => {
  it("POST returns 404 for an org-root campaign and creates NO folder", async () => {
    // Ownership query returns the org-root row (userId === brandId).
    prismaMock.campaign.findFirst.mockResolvedValue({
      id: CAMPAIGN_ID,
      userId: USER_ID,
      brandId: USER_ID,
      archivedAt: null,
    });

    const res = await POST(makeReq(validCreateBody), { params });

    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toMatch(/UGC Deal not found/i);
    // Guard fires before body parse / account ownership / folder write.
    expect(prismaMock.connectedAccount.findMany).not.toHaveBeenCalled();
    expect(prismaMock.driveWatchFolder.create).not.toHaveBeenCalled();
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("PATCH returns 404 for an org-root campaign and updates NO folder", async () => {
    prismaMock.campaign.findFirst.mockResolvedValue({
      id: CAMPAIGN_ID,
      userId: USER_ID,
      brandId: USER_ID,
      archivedAt: null,
    });

    const patchReq = new NextRequest(
      `http://localhost/api/campaigns/${CAMPAIGN_ID}/drive-watch`,
      {
        method: "PATCH",
        body: JSON.stringify({ isActive: true }),
        headers: { "Content-Type": "application/json" },
      },
    );
    const res = await PATCH(patchReq, { params });

    expect(res.status).toBe(404);
    // Guard fires before the existing-folder lookup / any update.
    expect(prismaMock.driveWatchFolder.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("POST still links a real replica campaign (brandId ≠ userId) — no over-blocking", async () => {
    prismaMock.campaign.findFirst.mockResolvedValue({
      id: CAMPAIGN_ID,
      userId: USER_ID,
      brandId: "brand-OTHER",
      archivedAt: null,
    });
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(null);
    prismaMock.driveWatchFolder.create.mockResolvedValue({
      id: "wf-1",
      campaignId: CAMPAIGN_ID,
      folderId: "abc123_-",
      folderName: "My Folder",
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
      tiktokAllowDuet: true,
      tiktokAllowStitch: true,
      tiktokIsBrandOrganic: false,
      tiktokIsBrandedContent: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const res = await POST(makeReq(validCreateBody), { params });
    expect(res.status).toBe(201);
    expect(prismaMock.driveWatchFolder.create).toHaveBeenCalled();
  });
});

// ─── #SEC-1 cross-tenant publish — postToAccountIds ownership ─────────────────
//
// EXPLOIT (verified): a Pro user POSTs their OWN campaign's drive-watch with
// postToAccountIds pointing at ANOTHER org's connectedAccount id. The worker
// then loads targets by id and publishes this campaign's imported videos onto
// the foreign social account. The route MUST reject any id the caller does not
// own — with 422 and ZERO persistence — on both create (POST) and repoint (PATCH).

describe("#SEC-1 POST — postToAccountIds must be owned by the caller", () => {
  beforeEach(() => {
    prismaMock.campaign.findFirst.mockResolvedValue({
      id: CAMPAIGN_ID,
      userId: USER_ID,
      archivedAt: null,
    });
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(null);
  });

  it("rejects a FOREIGN connectedAccount id (422, nothing persisted)", async () => {
    // "org-B-acct" EXISTS but belongs to another org — the row the drive-watch
    // worker would have published onto. This must never be pruned/accepted.
    prismaMock.connectedAccount.findMany.mockResolvedValue([
      { id: "org-B-acct", userId: "org-B-owner" },
    ]);

    const res = await POST(
      makeReq({ ...validCreateBody, postToAccountIds: ["org-B-acct"] }),
      { params },
    );

    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error).toMatch(/accounts not found/i);
    // The error NAMES the offending id rather than saying "one or more".
    expect(body.error).toContain("org-B-acct");
    // The lookup selects userId so foreign rows are distinguishable from ghosts.
    expect(prismaMock.connectedAccount.findMany).toHaveBeenCalledWith({
      where: { id: { in: ["org-B-acct"] } },
      select: { id: true, userId: true },
    });
    // NOTHING persisted — no DriveFolderConfig row created or updated.
    expect(prismaMock.driveWatchFolder.create).not.toHaveBeenCalled();
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("rejects a MIX of owned + foreign ids (422, nothing persisted)", async () => {
    prismaMock.connectedAccount.findMany.mockResolvedValue([
      { id: "acct-1", userId: USER_ID },
      { id: "org-B-acct", userId: "org-B-owner" },
    ]);

    const res = await POST(
      makeReq({ ...validCreateBody, postToAccountIds: ["acct-1", "org-B-acct"] }),
      { params },
    );

    expect(res.status).toBe(422);
    expect(prismaMock.driveWatchFolder.create).not.toHaveBeenCalled();
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("persists when ALL ids are owned (201)", async () => {
    prismaMock.connectedAccount.findMany.mockResolvedValue([
      { id: "acct-1", userId: USER_ID },
      { id: "acct-2", userId: USER_ID },
    ]);
    prismaMock.driveWatchFolder.create.mockResolvedValue({
      ...fullRow({ postToAccountIds: ["acct-1", "acct-2"] }),
    });

    const res = await POST(
      makeReq({ ...validCreateBody, postToAccountIds: ["acct-1", "acct-2"] }),
      { params },
    );

    expect(res.status).toBe(201);
    expect(prismaMock.driveWatchFolder.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ postToAccountIds: ["acct-1", "acct-2"] }),
    });
  });
});

describe("#SEC-1 PATCH — repointing postToAccountIds must be owned", () => {
  beforeEach(() => {
    prismaMock.campaign.findFirst.mockResolvedValue({
      id: CAMPAIGN_ID,
      userId: USER_ID,
      archivedAt: null,
    });
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(fullRow());
  });

  it("rejects repointing to a FOREIGN account id (422, no update)", async () => {
    prismaMock.connectedAccount.findMany.mockResolvedValue([
      { id: "org-B-acct", userId: "org-B-owner" },
    ]);

    const res = await PATCH(
      makePatchReq({ postToAccountIds: ["org-B-acct"] }),
      { params },
    );

    expect(res.status).toBe(422);
    expect(prismaMock.connectedAccount.findMany).toHaveBeenCalledWith({
      where: { id: { in: ["org-B-acct"] } },
      select: { id: true, userId: true },
    });
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("rejects a MIX of owned + foreign ids (422, no update)", async () => {
    prismaMock.connectedAccount.findMany.mockResolvedValue([
      { id: "acct-1", userId: USER_ID },
      { id: "org-B-acct", userId: "org-B-owner" },
    ]);

    const res = await PATCH(
      makePatchReq({ postToAccountIds: ["acct-1", "org-B-acct"] }),
      { params },
    );

    expect(res.status).toBe(422);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("allows repointing to all-owned ids (200)", async () => {
    prismaMock.connectedAccount.findMany.mockResolvedValue([
      { id: "acct-1", userId: USER_ID },
      { id: "acct-2", userId: USER_ID },
    ]);
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      fullRow({ postToAccountIds: ["acct-1", "acct-2"] }),
    );

    const res = await PATCH(
      makePatchReq({ postToAccountIds: ["acct-1", "acct-2"] }),
      { params },
    );

    expect(res.status).toBe(200);
    expect(prismaMock.driveWatchFolder.update).toHaveBeenCalledWith({
      where: { id: "wf-1", campaignId: CAMPAIGN_ID, swelloUseAccountDefaults: null, igFacebookCrosspost: null, swelloTrialReel: null, tiktokSoundUrl: null },
      data: { postToAccountIds: ["acct-1", "acct-2"] },
    });
  });

  it("does NOT run the ownership query when postToAccountIds is absent", async () => {
    prismaMock.driveWatchFolder.update.mockResolvedValue(fullRow());

    const res = await PATCH(makePatchReq({ isActive: false }), { params });

    expect(res.status).toBe(200);
    expect(prismaMock.connectedAccount.findMany).not.toHaveBeenCalled();
  });
});

// ─── GHOST ids — production lockout (owner report 2026-07-29) ────────────────
//
// postToAccountIds is an unconstrained String[] with NO foreign key, and neither
// hard-delete path (DELETE /api/accounts/[id], lib/connected-account/dedupe.ts)
// prunes it. A deleted account therefore left its id in the stored array; the
// Drive settings modal reloaded it into the selection set but rendered no row
// for it, so the user could not un-tick it and EVERY "Save Settings" 422'd with
// "One or more accounts not found". Five production folders across three users
// were locked out this way.
//
// Reproduced with the real row: DriveWatchFolder cms4zsinh0001l704jhim92lu,
// campaign "Invo 2" — ["cms4yryof…" (live INSTAGRAM @copy.niki), "cms4ysik3…"
// (no ConnectedAccount row at all)].
describe("PATCH — a GHOST account id must not brick the save", () => {
  const LIVE_IG = "cms4yryof0001jj04n98ts5k0";
  const GHOST = "cms4ysik30001l804lyubrker";
  const LIVE_FB = "cms72mts5000ljx042ese5xpn";

  beforeEach(() => {
    prismaMock.campaign.findFirst.mockResolvedValue({
      id: CAMPAIGN_ID,
      userId: USER_ID,
      archivedAt: null,
    });
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
      fullRow({ postToAccountIds: [LIVE_IG, GHOST] }),
    );
    // Only the live rows come back — the ghost has no ConnectedAccount row.
    prismaMock.connectedAccount.findMany.mockResolvedValue([
      { id: LIVE_IG, userId: USER_ID },
      { id: LIVE_FB, userId: USER_ID },
    ]);
  });

  it("saves (200) and PRUNES the ghost from the persisted array", async () => {
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      fullRow({ postToAccountIds: [LIVE_IG] }),
    );

    const res = await PATCH(
      makePatchReq({ postToAccountIds: [LIVE_IG, GHOST] }),
      { params },
    );

    expect(res.status).toBe(200);
    // The ghost is written OUT of the row, so the folder self-heals.
    expect(prismaMock.driveWatchFolder.update).toHaveBeenCalledWith({
      where: { id: "wf-1", campaignId: CAMPAIGN_ID, swelloUseAccountDefaults: null, igFacebookCrosspost: null, swelloTrialReel: null, tiktokSoundUrl: null },
      data: { postToAccountIds: [LIVE_IG] },
    });
  });

  it("lets the user ADD a new platform while the ghost is still selected", async () => {
    // The owner's exact action: ticking FACEBOOK @copy.niki (same handle as the
    // INSTAGRAM row — different platform, a distinct publish target) while the
    // invisible ghost was still in the selection set.
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      fullRow({ postToAccountIds: [LIVE_IG, LIVE_FB] }),
    );

    const res = await PATCH(
      makePatchReq({ postToAccountIds: [LIVE_IG, GHOST, LIVE_FB] }),
      { params },
    );

    expect(res.status).toBe(200);
    expect(prismaMock.driveWatchFolder.update).toHaveBeenCalledWith({
      where: { id: "wf-1", campaignId: CAMPAIGN_ID, swelloUseAccountDefaults: null, igFacebookCrosspost: null, swelloTrialReel: null, tiktokSoundUrl: null },
      data: { postToAccountIds: [LIVE_IG, LIVE_FB] },
    });
  });

  it("rejects (naming the id) when EVERY selected account is gone", async () => {
    prismaMock.connectedAccount.findMany.mockResolvedValue([]);

    const res = await PATCH(makePatchReq({ postToAccountIds: [GHOST] }), {
      params,
    });

    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error).toContain(GHOST);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });
});

describe("POST — a GHOST account id must not brick the create", () => {
  const LIVE_IG = "cms4yryof0001jj04n98ts5k0";
  const GHOST = "cms4ysik30001l804lyubrker";

  beforeEach(() => {
    prismaMock.campaign.findFirst.mockResolvedValue({
      id: CAMPAIGN_ID,
      userId: USER_ID,
      archivedAt: null,
    });
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(null);
    prismaMock.connectedAccount.findMany.mockResolvedValue([
      { id: LIVE_IG, userId: USER_ID },
    ]);
  });

  it("creates (201) with the ghost pruned out", async () => {
    prismaMock.driveWatchFolder.create.mockResolvedValue(
      fullRow({ postToAccountIds: [LIVE_IG] }),
    );

    const res = await POST(
      makeReq({ ...validCreateBody, postToAccountIds: [LIVE_IG, GHOST] }),
      { params },
    );

    expect(res.status).toBe(201);
    expect(prismaMock.driveWatchFolder.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ postToAccountIds: [LIVE_IG] }),
    });
  });
});

describe("PATCH /api/campaigns/[id]/drive-watch — Pro gate", () => {
  it("returns 403 for a Free user", async () => {
    requireProUserMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Pro only" }, { status: 403 }),
    });
    const req = new NextRequest(
      `http://localhost/api/campaigns/${CAMPAIGN_ID}/drive-watch`,
      {
        method: "PATCH",
        body: JSON.stringify({ isActive: true }),
        headers: { "Content-Type": "application/json" },
      },
    );
    const res = await PATCH(req, { params });
    expect(res.status).toBe(403);
    // Gate runs before any DB work / mutation.
    expect(prismaMock.campaign.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("uses requireSoftwareFeatureUser, not requireSession, for PATCH", async () => {
    requireProUserMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Pro only" }, { status: 403 }),
    });
    const req = new NextRequest(
      `http://localhost/api/campaigns/${CAMPAIGN_ID}/drive-watch`,
      {
        method: "PATCH",
        body: JSON.stringify({ isActive: true }),
        headers: { "Content-Type": "application/json" },
      },
    );
    await PATCH(req, { params });
    expect(requireProUserMock).toHaveBeenCalled();
    expect(requireSessionMock).not.toHaveBeenCalled();
  });
});

// ─── Instagram Trial Reel folder default — round trip ─────────────────────────
//
// The folder-level igTrialReelType is the per-platform default the drive-watch
// worker stamps onto every auto-imported video's INSTAGRAM PostTargets. It
// must survive POST (create) and PATCH (update/clear) and come back through
// sanitizeWatchFolder so the settings UI can pre-fill the Trial Reel card.

/** Full DriveWatchFolder row shape consumed by sanitizeWatchFolder. */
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
    captionMode: "filename",
    customCaption: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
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

describe("igTrialReelType folder default — POST/PATCH round trip", () => {
  beforeEach(() => {
    prismaMock.campaign.findFirst.mockResolvedValue({
      id: CAMPAIGN_ID,
      userId: USER_ID,
      archivedAt: null,
    });
  });

  it("POST persists igTrialReelType and returns it in the sanitized response", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(null);
    prismaMock.driveWatchFolder.create.mockResolvedValue(
      fullRow({ igTrialReelType: "manual" }),
    );

    const res = await POST(
      makeReq({ ...validCreateBody, igTrialReelType: "manual" }),
      { params },
    );
    expect(res.status).toBe(201);
    expect(prismaMock.driveWatchFolder.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ igTrialReelType: "manual" }),
    });
    const body = await res.json();
    expect(body.igTrialReelType).toBe("manual");
  });

  it("POST without igTrialReelType does not write the column (stays default)", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(null);
    prismaMock.driveWatchFolder.create.mockResolvedValue(fullRow());

    const res = await POST(makeReq(validCreateBody), { params });
    expect(res.status).toBe(201);
    const data = prismaMock.driveWatchFolder.create.mock.calls[0][0].data;
    expect("igTrialReelType" in data).toBe(false);
    const body = await res.json();
    expect(body.igTrialReelType).toBeNull();
  });

  it("PATCH updates igTrialReelType to performance and echoes it back", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(fullRow());
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      fullRow({ igTrialReelType: "performance" }),
    );

    const res = await PATCH(makePatchReq({ igTrialReelType: "performance" }), {
      params,
    });
    expect(res.status).toBe(200);
    expect(prismaMock.driveWatchFolder.update).toHaveBeenCalledWith({
      where: { id: "wf-1", campaignId: CAMPAIGN_ID, swelloUseAccountDefaults: null, igFacebookCrosspost: null, swelloTrialReel: null, tiktokSoundUrl: null },
      data: { igTrialReelType: "performance", igFacebookCrosspost: null, swelloTrialReel: null },
    });
    const body = await res.json();
    expect(body.igTrialReelType).toBe("performance");
  });

  it("PATCH with null clears the default (back to normal reels)", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
      fullRow({ igTrialReelType: "manual" }),
    );
    prismaMock.driveWatchFolder.update.mockResolvedValue(fullRow());

    const res = await PATCH(makePatchReq({ igTrialReelType: null }), { params });
    expect(res.status).toBe(200);
    expect(prismaMock.driveWatchFolder.update).toHaveBeenCalledWith({
      where: { id: "wf-1", campaignId: CAMPAIGN_ID, swelloUseAccountDefaults: null, igFacebookCrosspost: null, swelloTrialReel: null, tiktokSoundUrl: null },
      data: { igTrialReelType: null, igFacebookCrosspost: null, swelloTrialReel: null },
    });
    const body = await res.json();
    expect(body.igTrialReelType).toBeNull();
  });

  it("PATCH compares the saved Boosted trial reel in the write's CAS and echoes it", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(fullRow({ swelloTrialReel: true }));
    prismaMock.driveWatchFolder.update.mockResolvedValue(fullRow({ swelloTrialReel: true, igTrialReelType: "performance" }));

    const res = await PATCH(makePatchReq({ igTrialReelType: "performance" }), { params });
    expect(res.status).toBe(200);
    expect(prismaMock.driveWatchFolder.update.mock.calls[0][0].where).toMatchObject({ swelloTrialReel: true });
    expect((await res.json()).swelloTrialReel).toBe(true);
  });

  it("rejects an invalid igTrialReelType value with 400 (no DB write)", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(fullRow());

    const res = await PATCH(makePatchReq({ igTrialReelType: "auto" }), {
      params,
    });
    expect(res.status).toBe(400);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });
});

// ─── ULTRA two-folder flow (rawFolderId / readyFolderId) — Inc 9 ─────────────
//
// RAW = creator uploads, READY = VA-edited; the watcher imports Ultra videos
// ONLY from READY (?? folderId). These are OPTIONAL additive fields: the ids
// must obey the same charset pin as folderId (Drive `q=` query safety), they
// must round-trip through create/patch/sanitize, and PATCH null must clear.

describe("ULTRA rawFolderId/readyFolderId — validation + round trip", () => {
  beforeEach(() => {
    prismaMock.campaign.findFirst.mockResolvedValue({
      id: CAMPAIGN_ID,
      userId: USER_ID,
      archivedAt: null,
    });
  });

  it("POST rejects a rawFolderId with an invalid charset (400, no DB write)", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(null);
    const res = await POST(
      makeReq({ ...validCreateBody, rawFolderId: "bad id'); drop--" }),
      { params },
    );
    expect(res.status).toBe(400);
    expect(prismaMock.driveWatchFolder.create).not.toHaveBeenCalled();
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("PATCH rejects a readyFolderId with an invalid charset (400, no DB write)", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(fullRow());
    const res = await PATCH(
      makePatchReq({ readyFolderId: "https://drive.google.com/x" }),
      { params },
    );
    expect(res.status).toBe(400);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("POST persists both folder ids + names and echoes them in the sanitized response", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(null);
    prismaMock.driveWatchFolder.create.mockResolvedValue(
      fullRow({
        rawFolderId: "raw_123-",
        rawFolderName: "RAW",
        readyFolderId: "ready_456-",
        readyFolderName: "READY",
      }),
    );

    const res = await POST(
      makeReq({
        ...validCreateBody,
        rawFolderId: "raw_123-",
        rawFolderName: "RAW",
        readyFolderId: "ready_456-",
        readyFolderName: "READY",
      }),
      { params },
    );
    expect(res.status).toBe(201);
    expect(prismaMock.driveWatchFolder.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        rawFolderId: "raw_123-",
        rawFolderName: "RAW",
        readyFolderId: "ready_456-",
        readyFolderName: "READY",
      }),
    });
    const body = await res.json();
    expect(body.rawFolderId).toBe("raw_123-");
    expect(body.rawFolderName).toBe("RAW");
    expect(body.readyFolderId).toBe("ready_456-");
    expect(body.readyFolderName).toBe("READY");
  });

  it("POST without the fields does not write the columns (single-folder setups untouched)", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(null);
    prismaMock.driveWatchFolder.create.mockResolvedValue(fullRow());

    const res = await POST(makeReq(validCreateBody), { params });
    expect(res.status).toBe(201);
    const data = prismaMock.driveWatchFolder.create.mock.calls[0][0].data;
    expect("rawFolderId" in data).toBe(false);
    expect("rawFolderName" in data).toBe(false);
    expect("readyFolderId" in data).toBe(false);
    expect("readyFolderName" in data).toBe(false);
    const body = await res.json();
    expect(body.rawFolderId).toBeNull();
    expect(body.readyFolderId).toBeNull();
  });

  it("PATCH sets readyFolderId and echoes it back", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(fullRow());
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      fullRow({ readyFolderId: "ready_456-", readyFolderName: "READY" }),
    );

    const res = await PATCH(
      makePatchReq({ readyFolderId: "ready_456-", readyFolderName: "READY" }),
      { params },
    );
    expect(res.status).toBe(200);
    expect(prismaMock.driveWatchFolder.update).toHaveBeenCalledWith({
      where: { id: "wf-1", campaignId: CAMPAIGN_ID, swelloUseAccountDefaults: null, igFacebookCrosspost: null, swelloTrialReel: null, tiktokSoundUrl: null },
      data: { readyFolderId: "ready_456-", readyFolderName: "READY" },
    });
    const body = await res.json();
    expect(body.readyFolderId).toBe("ready_456-");
    expect(body.readyFolderName).toBe("READY");
  });

  it("PATCH with nulls clears both folders (back to single-folder behavior)", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
      fullRow({ rawFolderId: "raw_123-", readyFolderId: "ready_456-" }),
    );
    prismaMock.driveWatchFolder.update.mockResolvedValue(fullRow());

    const res = await PATCH(
      makePatchReq({ rawFolderId: null, readyFolderId: null }),
      { params },
    );
    expect(res.status).toBe(200);
    expect(prismaMock.driveWatchFolder.update).toHaveBeenCalledWith({
      where: { id: "wf-1", campaignId: CAMPAIGN_ID, swelloUseAccountDefaults: null, igFacebookCrosspost: null, swelloTrialReel: null, tiktokSoundUrl: null },
      data: { rawFolderId: null, readyFolderId: null },
    });
    const body = await res.json();
    expect(body.rawFolderId).toBeNull();
    expect(body.readyFolderId).toBeNull();
  });
});

describe("DELETE /api/campaigns/[id]/drive-watch — stays session-only", () => {
  it("uses requireSession (downgraded users can still tear down)", async () => {
    prismaMock.campaign.findFirst.mockResolvedValue({
      id: CAMPAIGN_ID,
      userId: USER_ID,
      archivedAt: null,
    });
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue({ id: "wf-1" });
    prismaMock.driveWatchFolder.delete.mockResolvedValue({ id: "wf-1" });

    const req = new NextRequest(
      `http://localhost/api/campaigns/${CAMPAIGN_ID}/drive-watch`,
      { method: "DELETE" },
    );
    const res = await DELETE(req, { params });
    expect(res.status).toBe(200);
    expect(requireSessionMock).toHaveBeenCalled();
    expect(requireProUserMock).not.toHaveBeenCalled();
    expect(prismaMock.driveWatchFolder.delete).toHaveBeenCalledWith({ where: { id: "wf-1", campaignId: CAMPAIGN_ID } });
  });
});


// ─── Caption setting (filename default / one caption for all) ───────────────

describe("captionMode / customCaption folder setting", () => {
  beforeEach(() => {
    prismaMock.campaign.findFirst.mockResolvedValue({
      id: CAMPAIGN_ID,
      userId: USER_ID,
      archivedAt: null,
    });
  });

  it("POST without caption fields does not write them (DB default is filename)", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(null);
    prismaMock.driveWatchFolder.create.mockResolvedValue(fullRow());

    const res = await POST(makeReq(validCreateBody), { params });
    expect(res.status).toBe(201);
    const data = prismaMock.driveWatchFolder.create.mock.calls[0][0].data;
    expect("captionMode" in data).toBe(false);
    expect("customCaption" in data).toBe(false);
    const body = await res.json();
    expect(body.captionMode).toBe("filename");
    expect(body.customCaption).toBeNull();
  });

  it("POST persists custom mode + caption and returns them", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(null);
    prismaMock.driveWatchFolder.create.mockResolvedValue(
      fullRow({ captionMode: "custom", customCaption: "Link in bio" }),
    );

    const res = await POST(
      makeReq({
        ...validCreateBody,
        captionMode: "custom",
        customCaption: "  Link in bio  ",
      }),
      { params },
    );
    expect(res.status).toBe(201);
    expect(prismaMock.driveWatchFolder.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        captionMode: "custom",
        customCaption: "Link in bio",
      }),
    });
    const body = await res.json();
    expect(body.captionMode).toBe("custom");
    expect(body.customCaption).toBe("Link in bio");
  });

  it("POST refuses custom mode with an empty caption (no write)", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(null);

    const res = await POST(
      makeReq({
        ...validCreateBody,
        captionMode: "custom",
        customCaption: "   ",
      }),
      { params },
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/type the caption/i);
    expect(prismaMock.driveWatchFolder.create).not.toHaveBeenCalled();
  });

  it("PATCH updates custom caption and echoes it back", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(fullRow());
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      fullRow({ captionMode: "custom", customCaption: "One caption" }),
    );

    const res = await PATCH(
      makePatchReq({ captionMode: "custom", customCaption: "One caption" }),
      { params },
    );
    expect(res.status).toBe(200);
    expect(prismaMock.driveWatchFolder.update).toHaveBeenCalledWith({
      where: { id: "wf-1", campaignId: CAMPAIGN_ID, swelloUseAccountDefaults: null, igFacebookCrosspost: null, swelloTrialReel: null, tiktokSoundUrl: null },
      data: { captionMode: "custom", customCaption: "One caption" },
    });
    const body = await res.json();
    expect(body.captionMode).toBe("custom");
    expect(body.customCaption).toBe("One caption");
  });

  it("PATCH refuses custom mode with an empty caption (no write)", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(fullRow());

    const res = await PATCH(
      makePatchReq({ captionMode: "custom", customCaption: "" }),
      { params },
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/type the caption/i);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("PATCH isActive alone does not require a caption (pause still works)", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(fullRow());
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      fullRow({ isActive: false }),
    );

    const res = await PATCH(makePatchReq({ isActive: false }), { params });
    expect(res.status).toBe(200);
    expect(prismaMock.driveWatchFolder.update).toHaveBeenCalledWith({
      where: { id: "wf-1", campaignId: CAMPAIGN_ID, swelloUseAccountDefaults: null, igFacebookCrosspost: null, swelloTrialReel: null, tiktokSoundUrl: null },
      data: { isActive: false },
    });
  });

  it("sanitize treats a missing captionMode as filename (existing rows)", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(null);
    const legacy = fullRow();
    delete (legacy as { captionMode?: string }).captionMode;
    delete (legacy as { customCaption?: string | null }).customCaption;
    prismaMock.driveWatchFolder.create.mockResolvedValue(legacy);

    const res = await POST(makeReq(validCreateBody), { params });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.captionMode).toBe("filename");
    expect(body.customCaption).toBeNull();
  });
});
