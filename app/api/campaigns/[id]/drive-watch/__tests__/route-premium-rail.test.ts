/**
 * ⛳ THE DRIVE FOLDER'S RAIL, THROUGH THE REAL ROUTE.
 *
 * ═══ SUPERSEDED 2026-08-31 ════════════════════════════════════════════════
 * This file used to assert the OPPOSITE: that the route neither accepts nor
 * persists `premiumRail`, under the 2026-08-15 ruling that the campaign owns
 * the rail and "that switch is dead". Owner, 2026-08-31, verbatim:
 *
 *   *"For every campaign, for Boosted campaigns on the Google Drive thing, the
 *   user should be able to select if they want it normally posted or Boosted
 *   and also the hour time frames every day. Obviously make sure that it allows
 *   for the 3-hour rule for Boosted posting and then make sure that the count
 *   selection for Boosted versus normal is correct on there too."*
 *
 * So the switch is live again. `DriveWatchFolder.premiumRail` and the worker's
 * `stampPremiumRail(driveCampaignBoosted, folder.premiumRail)` had BOTH existed
 * since 2026-08-18 (migration 20260818090000_drive_watch_folder_premium_rail);
 * the field was missing from this route's two zod schemas and nothing else, so
 * every save silently dropped it, the column stayed NULL forever, and
 * `stampPremiumRail(true, null)` meant a boosted deal could never opt out.
 *
 * Three states, and the third is the point: NULL = never chose (follow the
 * campaign), false = normal rail, true = boosted rail.
 *
 * ═══ AND THE MONEY GUARD ══════════════════════════════════════════════════
 * `postToAccountIds` was checked for OWNERSHIP and nothing else, while the rail
 * decides the price: `lib/scheduling/hooks.ts` bills `PREMIUM_POST_CREDITS *
 * targetCount` on a boosted row. A boosted folder holding the creator's own API
 * accounts therefore billed the partner rate, per platform, for destinations the
 * partner cannot post to. The rails are disjoint and told apart by the token, so
 * the route asks Postgres with `sameRailWhere` and REFUSES a wrong-rail id
 * rather than pruning it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { requireProUserMock, prismaMock, verifyDriveFoldersMock } = vi.hoisted(
  () => ({
    requireProUserMock: vi.fn(),
    verifyDriveFoldersMock: vi.fn(),
    prismaMock: {
      $queryRaw: vi.fn(async () => []),
      $transaction: vi.fn(),
      swelloAccountMapping: { findUnique: vi.fn(), count: vi.fn() },
      campaign: { findFirst: vi.fn(), findUnique: vi.fn() },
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
import { BOOSTED_TIKTOK_DEFAULTS_REQUIRED } from "@/lib/swello/drive-settings";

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
    postWindowStartHour: null,
    postWindowEndHour: null,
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
    // The rail is gated on this, so the default fixture has to carry it.
    fulfilment: "BOOSTED",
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

describe("Drive explicit Swello TikTok consent through the real API", () => {
  beforeEach(() => {
    const folder = row({ premiumRail: true, postToAccountIds: ["tt"], swelloUseAccountDefaults: null });
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(folder);
    prismaMock.driveWatchFolder.update.mockImplementation(async ({ data }) => ({ ...folder, ...data }));
    prismaMock.$transaction.mockImplementation(async fn => fn(prismaMock));
    prismaMock.campaign.findUnique.mockResolvedValue({ id: CAMPAIGN_ID, userId: USER_ID, fulfilment: "BOOSTED", archivedAt: null });
    const account = { id: "tt", userId: USER_ID, campaignId: CAMPAIGN_ID, platform: "TIKTOK", provider: "PARTNER", accessToken: "", disconnectedAt: null, providerAccountId: "1", platformUserId: "partner:swello:1" };
    prismaMock.connectedAccount.findMany.mockResolvedValue([account]);
    prismaMock.swelloAccountMapping.findUnique.mockResolvedValue({ id: "mapping", creatorMappingId: "creator", connectedAccountId: "tt", platform: "TIKTOK", remoteAccountId: 1, creatorMapping: { creatorUserId: USER_ID, campaignId: CAMPAIGN_ID, revokedAt: null }, connectedAccount: account });
    prismaMock.swelloAccountMapping.count.mockResolvedValue(1);
  });
  it.each(["POST", "PATCH"])("%s persists and returns only explicit consent", async method => {
    const input = { tiktokSettings: { mode: "SWELLO_ACCOUNT_DEFAULTS" }, ...(method === "POST" ? { folderId: "folder", folderName: "Videos", postToAccountIds: ["tt"], premiumRail: true } : {}) };
    const response = method === "POST" ? await POST(postReq(input), { params }) : await PATCH(patchReq(input), { params });
    expect(response.status).toBeLessThan(300);
    expect((await response.json()).swelloUseAccountDefaults).toBe(true);
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    expect(postWritten()).not.toHaveProperty("tiktokSettings");
  });
  it("rejects unknown mode fields and mixed native input before writing", async () => {
    expect((await PATCH(patchReq({ tiktokSettings: { mode: "SWELLO_ACCOUNT_DEFAULTS", allowComment: true } }), { params })).status).toBe(400);
    expect((await PATCH(patchReq({ tiktokSettings: { mode: "SWELLO_ACCOUNT_DEFAULTS" }, tiktokAllowComment: false }), { params })).status).toBe(409);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });
  // Moved 2026-10-17: native TikTok choices on the Boosted rail imported posts
  // Boosted posting can never send (retried every 2 minutes, never told). They
  // are refused there now; switching the folder to normal posting still revokes.
  it("omission preserves consent; native choices are refused on the Boosted rail and revoke it on the normal rail", async () => {
    const folder = row({ premiumRail: true, postToAccountIds: ["tt"], swelloUseAccountDefaults: true });
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(folder);
    prismaMock.driveWatchFolder.update.mockImplementation(async ({ data }) => ({ ...folder, ...data }));
    expect((await PATCH(patchReq({ autoApprove: false }), { params })).status).toBe(200);
    expect(patchWritten()).not.toHaveProperty("swelloUseAccountDefaults");
    prismaMock.driveWatchFolder.update.mockClear();
    const refused = await PATCH(patchReq({ tiktokPrivacyLevel: "SELF_ONLY", tiktokAllowComment: false }), { params });
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toBe(BOOSTED_TIKTOK_DEFAULTS_REQUIRED);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
    expect((await PATCH(patchReq({ premiumRail: false, tiktokPrivacyLevel: "SELF_ONLY", tiktokAllowComment: false }), { params })).status).toBe(200);
    expect(patchWritten()).toMatchObject({ premiumRail: false, swelloUseAccountDefaults: false, tiktokPrivacyLevel: "SELF_ONLY", tiktokAllowComment: false });
  });
  it.each(["POST", "PATCH"])("%s refuses a Boosted folder whose TikTok has no account-defaults consent, in words that never name the partner", async method => {
    // The production shape (2026-10-17): follows the Boosted deal, consent false, a native privacy level.
    const folder = row({ premiumRail: null, postToAccountIds: ["tt"], swelloUseAccountDefaults: false, tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE" });
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(folder);
    const input = { postToAccountIds: ["tt"], ...(method === "POST" ? { folderId: "folder", folderName: "Videos" } : {}) };
    const response = method === "POST" ? await POST(postReq(input), { params }) : await PATCH(patchReq(input), { params });
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.error).toBe(BOOSTED_TIKTOK_DEFAULTS_REQUIRED);
    expect(body.error).not.toMatch(/swello/i);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
    expect(prismaMock.driveWatchFolder.create).not.toHaveBeenCalled();
    // Pausing the folder stays possible, and the saved choice is not flipped.
    expect((await PATCH(patchReq({ isActive: false }), { params })).status).toBe(200);
    expect(patchWritten()).toEqual({ isActive: false });
  });
  it("rejects unavailable capability before persisting", async () => {
    prismaMock.swelloAccountMapping.count.mockResolvedValue(0);
    expect((await PATCH(patchReq({ tiktokSettings: { mode: "SWELLO_ACCOUNT_DEFAULTS" } }), { params })).status).toBe(409);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });
  it.each(["accounts", "rail"])("rejects a stale native %s edit after another request grants consent", async field => {
    const stale = row({ premiumRail: true, postToAccountIds: ["tt"], swelloUseAccountDefaults: null });
    const current = { ...stale, swelloUseAccountDefaults: true, updatedAt: new Date(stale.updatedAt.getTime() + 1) };
    prismaMock.driveWatchFolder.findUnique.mockResolvedValueOnce(stale).mockResolvedValue(current);
    prismaMock.connectedAccount.findMany.mockImplementation(async ({ where }) => where.id.in.map((id: string) => ({ id, userId: USER_ID })));
    prismaMock.driveWatchFolder.update.mockImplementation(async ({ where, data }) => {
      if ("swelloUseAccountDefaults" in where && where.swelloUseAccountDefaults !== current.swelloUseAccountDefaults) throw { code: "P2025" };
      return Object.assign(current, data);
    });
    const response = await PATCH(patchReq(field === "accounts" ? { postToAccountIds: ["different"] } : { premiumRail: false }), { params });
    expect(response.status).toBe(409);
    expect(current).toMatchObject({ postToAccountIds: ["tt"], premiumRail: true, swelloUseAccountDefaults: true });
  });
});

describe("PATCH drive-watch — the folder's rail is a real choice", () => {
  it("persists an explicit boosted choice", async () => {
    const res = await PATCH(patchReq({ premiumRail: true, autoApprove: false }), {
      params,
    });
    expect(res.status).toBe(200);
    expect(patchWritten()!.premiumRail).toBe(true);
  });

  it("D4: a Boosted save with the trial off and no Instagram choice clears the saved trial reel", async () => {
    const res = await PATCH(patchReq({ premiumRail: true, igTrialReelType: null }), { params });
    expect(res.status).toBe(200);
    expect(patchWritten()).toMatchObject({ igFacebookCrosspost: null, swelloTrialReel: null });
  });

  it("persists an explicit NORMAL choice — the whole point of the feature", () => {
    // The one state a boolean-with-a-default column could not have expressed,
    // and the one the owner actually asked for on a boosted deal.
    return PATCH(patchReq({ premiumRail: false, autoApprove: true }), { params })
      .then(async (res) => {
        expect(res.status).toBe(200);
        expect(patchWritten()!.premiumRail).toBe(false);
      });
  });

  it("persists an explicit null — 'never chose', not a fabricated false", async () => {
    const res = await PATCH(patchReq({ premiumRail: null, autoApprove: true }), {
      params,
    });
    expect(res.status).toBe(200);
    expect(Object.hasOwn(patchWritten()!, "premiumRail")).toBe(true);
    expect(patchWritten()!.premiumRail).toBeNull();
  });

  it("400s a non-boolean rather than writing garbage into the column", async () => {
    const res = await PATCH(patchReq({ premiumRail: "yes", autoApprove: true }), {
      params,
    });
    expect(res.status).toBe(400);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("returns the stored rail so the panel can render the toggle in the right position", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
      row({ premiumRail: false }),
    );
    const res = await PATCH(patchReq({ autoApprove: false }), { params });
    const body = (await res.json()) as { watchFolder?: Record<string, unknown> };
    const shaped = body.watchFolder ?? (body as Record<string, unknown>);
    expect(Object.hasOwn(shaped, "premiumRail")).toBe(true);
  });

  it("leaves the column alone when the patch does not mention it", async () => {
    const res = await PATCH(patchReq({ autoApprove: false }), { params });
    expect(res.status).toBe(200);
    expect(Object.hasOwn(patchWritten()!, "premiumRail")).toBe(false);
  });
});

describe("POST drive-watch — the folder's rail is a real choice", () => {
  const createBody = {
    folderId: "legit-folder-id",
    folderName: "Client Videos",
    postToAccountIds: ["acct-1"],
    premiumRail: false,
  };

  it("persists the folder rail on create", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(null);
    const res = await POST(postReq(createBody), { params });
    expect(res.status).toBe(201);
    expect(postWritten()!.premiumRail).toBe(false);
  });

  it("persists the folder rail on POST upsert", async () => {
    const res = await POST(postReq({ ...createBody, premiumRail: true }), {
      params,
    });
    expect([200, 201]).toContain(res.status);
    expect(postWritten()!.premiumRail).toBe(true);
  });

  it("omits the column entirely when the body does not send it", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(null);
    const { premiumRail: _omit, ...noRail } = createBody;
    const res = await POST(postReq(noRail), { params });
    expect(res.status).toBe(201);
    expect(Object.hasOwn(postWritten()!, "premiumRail")).toBe(false);
  });
});

/**
 * ⛳ THE MONEY GUARD. A boosted account is a ConnectedAccount row with an EMPTY
 * `accessToken` (the partner posts by hand); an API-rail account has a real
 * one. The route proves the rail in SQL with `sameRailWhere`, so these tests
 * drive the mock off `where.accessToken` exactly as Postgres would.
 */
describe("drive-watch — postToAccountIds must be on the folder's rail", () => {
  /** `partner` ids get `accessToken: ""`; everything else gets a token. */
  function wireAccounts(partnerIds: readonly string[]) {
    prismaMock.connectedAccount.findMany.mockImplementation(
      async ({
        where,
      }: {
        where: { id: { in: string[] }; accessToken?: "" | { not: "" } };
      }) => {
        const rows = where.id.in.map((id) => ({
          id,
          userId: USER_ID,
          partner: partnerIds.includes(id),
        }));
        const filtered =
          where.accessToken === undefined
            ? rows
            : where.accessToken === ""
              ? rows.filter((r) => r.partner)
              : rows.filter((r) => !r.partner);
        return filtered.map((r) => ({ id: r.id, userId: r.userId }));
      },
    );
  }

  const boostedCampaign = {
    id: CAMPAIGN_ID,
    userId: USER_ID,
    brandId: null,
    archivedAt: null,
    fulfilment: "BOOSTED",
  };

  it("refuses the creator's own API accounts on a BOOSTED folder", async () => {
    prismaMock.campaign.findFirst.mockResolvedValue(boostedCampaign);
    wireAccounts([]); // every id is an API-rail account
    const res = await PATCH(
      patchReq({ premiumRail: true, postToAccountIds: ["acct-api"] }),
      { params },
    );
    expect(res.status).toBe(422);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
    const body = (await res.json()) as { error: string };
    // Names the ids AND the way out — the account list is not editable from the
    // error, so "invalid" alone would be an instruction nobody can follow.
    expect(body.error).toContain("acct-api");
    expect(body.error).toMatch(/pick normal posting/i);
  });

  it("refuses partner handles on a NORMAL-rail folder", async () => {
    prismaMock.campaign.findFirst.mockResolvedValue(boostedCampaign);
    wireAccounts(["acct-partner"]);
    const res = await PATCH(
      patchReq({ premiumRail: false, postToAccountIds: ["acct-partner"] }),
      { params },
    );
    expect(res.status).toBe(422);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("accepts partner handles on a BOOSTED folder", async () => {
    prismaMock.campaign.findFirst.mockResolvedValue(boostedCampaign);
    wireAccounts(["acct-partner"]);
    const res = await PATCH(
      patchReq({ premiumRail: true, postToAccountIds: ["acct-partner"] }),
      { params },
    );
    expect(res.status).toBe(200);
    expect(patchWritten()!.postToAccountIds).toEqual(["acct-partner"]);
  });

  it("checks the rail the patch LEAVES BEHIND, not the one it replaces", async () => {
    // Stored rail is boosted; this patch turns it off while re-pointing to a
    // partner handle. Validating against the OLD rail would let it through.
    prismaMock.campaign.findFirst.mockResolvedValue(boostedCampaign);
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
      row({ premiumRail: true }),
    );
    wireAccounts(["acct-partner"]);
    const res = await PATCH(
      patchReq({ premiumRail: false, postToAccountIds: ["acct-partner"] }),
      { params },
    );
    expect(res.status).toBe(422);
  });

  it("a BARE rail flip re-checks the STORED ids — it is a re-point too", async () => {
    // `{ premiumRail: false }` alone changes nothing about postToAccountIds and
    // everything about what they mean. Without this the stored partner handles
    // would quietly become normal-rail targets nothing can publish to.
    prismaMock.campaign.findFirst.mockResolvedValue(boostedCampaign);
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
      row({ premiumRail: true, postToAccountIds: ["acct-partner"] }),
    );
    wireAccounts(["acct-partner"]);
    const res = await PATCH(patchReq({ premiumRail: false }), { params });
    expect(res.status).toBe(422);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("a NORMAL campaign is always the API rail, whatever the folder stores", async () => {
    // `stampPremiumRail` gates on fulfilment, so a stray `premiumRail: true`
    // here must NOT make the partner handles acceptable.
    prismaMock.campaign.findFirst.mockResolvedValue({
      ...boostedCampaign,
      fulfilment: "NORMAL",
    });
    wireAccounts(["acct-partner"]);
    const res = await PATCH(
      patchReq({ premiumRail: true, postToAccountIds: ["acct-partner"] }),
      { params },
    );
    expect(res.status).toBe(422);
  });
});

describe("drive-watch — the daily posting window", () => {
  it("persists both hours", async () => {
    const res = await PATCH(
      patchReq({ postWindowStartHour: 10, postWindowEndHour: 18 }),
      { params },
    );
    expect(res.status).toBe(200);
    expect(patchWritten()!.postWindowStartHour).toBe(10);
    expect(patchWritten()!.postWindowEndHour).toBe(18);
  });

  it("refuses an inverted window instead of silently resetting it to 9-21", async () => {
    const res = await PATCH(
      patchReq({ postWindowStartHour: 20, postWindowEndHour: 8 }),
      { params },
    );
    expect(res.status).toBe(400);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("checks a one-ended patch against the STORED other end", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
      row({ postWindowStartHour: 9, postWindowEndHour: 12 }),
    );
    const res = await PATCH(patchReq({ postWindowStartHour: 20 }), { params });
    expect(res.status).toBe(400);
  });

  it("leaves a legacy folder's NULL window alone", async () => {
    const res = await PATCH(patchReq({ autoApprove: false }), { params });
    expect(res.status).toBe(200);
    expect(Object.hasOwn(patchWritten()!, "postWindowStartHour")).toBe(false);
  });
});
