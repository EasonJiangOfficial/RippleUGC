/**
 * PATCH /api/campaigns/[id]/drive-watch — the folder's RAIL choice.
 *
 * Owner, 2026-08-14: *"For Google Drive I should be able to choose whether post
 * should be posted normally or boosted depending on the campaign status,
 * boosted or normal"*, with boosted the default on a boosted campaign.
 *
 * `DriveWatchFolder.premiumRail` is NULLABLE WITH NO DEFAULT and carries THREE
 * states — `null` "never chose, follow the campaign", `false` "chose normal",
 * `true` "chose boosted" — so the wire format has to be able to express all
 * three, and a PATCH that omits the field must not disturb the stored one.
 *
 * ═══ WHY THIS ROUTE DOES **NOT** CHECK `Campaign.fulfilment` ════════════════
 * It looks like a missing authorisation check, and it is not one. The route
 * stores an INTENT; the rail is decided later, in exactly one place
 * (`resolvePublishDestination` → `resolvePublishRouting`), which re-reads plan
 * eligibility, Sheet availability AND campaign fulfilment at the moment the
 * post is actually dispatched.
 *
 * A gate here would be WORSE than redundant, for two independent reasons:
 *   1. It would be a SECOND place the boosted rule lives, and this repo has
 *      been burned repeatedly by exactly that (the edit gate at two call sites
 *      that disagreed; the trial meter with two counters and two windows).
 *   2. It would be WRONG ACROSS TIME. A campaign can be boosted and un-boosted
 *      long after the folder is configured. Refusing the write would let a
 *      creator's stored preference be destroyed by a temporary campaign state,
 *      and permitting it would still prove nothing about the state at publish
 *      time. Only the dispatch-time read is authoritative.
 *
 * The last case below PINS that downgrade for real, so someone reading the
 * route in isolation and "helpfully" adding a fulfilment gate has to delete a
 * passing test that explains why not.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { resolvePublishRouting } from "@/lib/plan/publish-routing";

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

import { PATCH } from "@/app/api/campaigns/[id]/drive-watch/route";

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
    premiumRail: null,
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

/** The `data` object the route handed prisma, or null if it never wrote. */
function writtenData(): Record<string, unknown> | null {
  const call = prismaMock.driveWatchFolder.update.mock.calls[0];
  return call ? (call[0] as { data: Record<string, unknown> }).data : null;
}

describe("PATCH drive-watch — premiumRail persistence", () => {
  it("persists an explicit boosted choice", async () => {
    const res = await PATCH(patchReq({ premiumRail: true }), { params });
    expect(res.status).toBe(200);
    expect(writtenData()).toMatchObject({ premiumRail: true });
  });

  it("persists an explicit NORMAL choice — false is a decision, not an absence", async () => {
    const res = await PATCH(patchReq({ premiumRail: false }), { params });
    expect(res.status).toBe(200);
    expect(writtenData()).toMatchObject({ premiumRail: false });
  });

  it("persists an explicit null — back to 'follow the campaign'", async () => {
    const res = await PATCH(patchReq({ premiumRail: null }), { params });
    expect(res.status).toBe(200);
    const data = writtenData();
    expect(data).not.toBeNull();
    expect(Object.hasOwn(data!, "premiumRail")).toBe(true);
    expect(data!.premiumRail).toBeNull();
  });

  it("leaves the stored value alone when the field is omitted", async () => {
    const res = await PATCH(patchReq({ autoApprove: false }), { params });
    expect(res.status).toBe(200);
    expect(Object.hasOwn(writtenData()!, "premiumRail")).toBe(false);
  });

  it("rejects a non-boolean", async () => {
    const res = await PATCH(patchReq({ premiumRail: "yes" }), { params });
    expect(res.status).toBe(400);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("returns the stored value so the UI can pre-fill the control", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
      row({ premiumRail: false }),
    );
    const res = await PATCH(patchReq({ premiumRail: false }), { params });
    const body = (await res.json()) as { watchFolder?: Record<string, unknown> };
    const shaped = body.watchFolder ?? (body as Record<string, unknown>);
    expect(Object.hasOwn(shaped, "premiumRail")).toBe(true);
    expect(shaped.premiumRail).toBe(false);
  });
});

describe("the rail gate lives DOWNSTREAM, not on this route", () => {
  it("does not consult Campaign.fulfilment when storing the preference", async () => {
    await PATCH(patchReq({ premiumRail: true }), { params });
    // The route reads the campaign for OWNERSHIP only. If someone adds a
    // fulfilment gate here, it will have to select the column — and that is
    // the second home for the boosted rule this test exists to prevent.
    const select = prismaMock.campaign.findFirst.mock.calls
      .map((c) => (c[0] as { select?: Record<string, unknown> })?.select)
      .filter(Boolean);
    for (const s of select) {
      expect(
        Object.hasOwn(s!, "fulfilment"),
        "the drive-watch route must NOT gate on campaign fulfilment — the rail " +
          "is decided at dispatch time by resolvePublishRouting, which re-reads " +
          "it. A gate here is a second home for the rule AND is wrong across " +
          "time, because a campaign can be un-boosted after the folder is saved.",
      ).toBe(false);
    }
  });

  it("and that downstream gate really does refuse a non-boosted campaign", () => {
    // The stored `true` above is only ever a REQUEST. This is what makes
    // storing it without a gate safe.
    expect(
      resolvePublishRouting({
        plan: "PRO",
        premiumRail: true,
        premiumRailAvailable: true,
        campaignBoosted: false,
      }),
    ).toBe("AUTO_PUBLISH");
    expect(
      resolvePublishRouting({
        plan: "PRO",
        premiumRail: true,
        premiumRailAvailable: true,
        campaignBoosted: true,
      }),
    ).toBe("EXTERNAL_HANDOFF");
  });
});
