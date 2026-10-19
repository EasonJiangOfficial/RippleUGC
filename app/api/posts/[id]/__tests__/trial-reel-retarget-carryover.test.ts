/**
 * PATCH /api/posts/[id]: an accounts-only save deletes and recreates targets.
 * A Boosted trial reel must ride along (and be re-locked), never be dropped or
 * resurrected. Harness borrowed from tiktok-settings-carryover.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { requireSessionMock, prismaMock, createManyMock } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  createManyMock: vi.fn(),
  prismaMock: {
    scheduledPost: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    campaign: { findFirst: vi.fn(), findUnique: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
    postTarget: { findMany: vi.fn(), count: vi.fn() },
    video: { findFirst: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/session", () => ({ requireSession: requireSessionMock }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: vi.fn(), remove: vi.fn() },
  engagementQueue: { add: vi.fn() },
  cancelWarmupJobs: vi.fn(),
  cancelPostReminderJob: vi.fn(),
  enqueuePostReminder: vi.fn(),
}));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: vi.fn(),
  deleteStorageObject: vi.fn(),
  getPublicUrl: vi.fn(),
}));
vi.mock("@/lib/plan", () => ({ canCreatePost: vi.fn() }));
// The Swello YouTube lock reads mapping rows this fake does not model; the
// carry-over under test happens before it, and youtubeTargetFields stays real.
vi.mock("@/lib/swello/youtube-settings", async importOriginal => ({
  ...(await importOriginal<typeof import("@/lib/swello/youtube-settings")>()),
  lockSwelloYouTubeDefaultsInTx: vi.fn(async () => undefined),
}));

const lockInstagram = vi.hoisted(() => vi.fn(async () => undefined));
const targetUpdateMock = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock("@/lib/swello/instagram-settings", async importOriginal => ({
  ...(await importOriginal<typeof import("@/lib/swello/instagram-settings")>()),
  lockSwelloInstagramInTx: lockInstagram,
}));

import { PATCH } from "@/app/api/posts/[id]/route";
import { SwelloTikTokSettingsRefusal } from "@/lib/swello/tiktok-settings";

const USER_ID = "user-1";
const POST_ID = "post-1";
const TT_ID = "acct-tiktok";
const YT_ID = "acct-youtube";
const IG_ID = "acct-instagram";
let savedInstagram: Record<string, unknown>;

function makeReq(body: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/posts/${POST_ID}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}
const params = Promise.resolve({ id: POST_ID });

/** A TikTok target row already carrying valid, saved settings. */
const SAVED_TIKTOK_TARGET = {
  connectedAccountId: TT_ID,
  tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE",
  tiktokAllowComment: true,
  tiktokAllowDuet: false,
  tiktokAllowStitch: true,
  tiktokIsBrandOrganic: false,
  tiktokIsBrandedContent: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  savedInstagram = { connectedAccountId: IG_ID, igTrialReelType: null, igFacebookCrosspost: true, swelloTrialReel: true };
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });

  prismaMock.scheduledPost.findFirst.mockResolvedValue({
    publishTransport: null,
    id: POST_ID,
    userId: USER_ID,
    status: "SCHEDULED",
    description: "a real post",
    videoId: "vid-1",
    campaignId: null,
  });
  prismaMock.scheduledPost.update.mockResolvedValue({
    id: POST_ID,
    userId: USER_ID,
    status: "SCHEDULED",
    campaignId: null,
  });

  // Both accounts are owned by the user.
  const owned = [
    { id: TT_ID, platform: "TIKTOK", username: "writingwitheason" },
    { id: YT_ID, platform: "YOUTUBE", username: "writingwitheason" },
    { id: IG_ID, platform: "INSTAGRAM", username: "kentinvests" },
  ];
  prismaMock.connectedAccount.findMany.mockImplementation(async ({ where }: { where?: { id?: { in?: string[] } } }) => owned.filter(a => !where?.id?.in || where.id.in.includes(a.id)));

  // The route queries postTarget.findMany twice: once for the TikTok carry-over
  // (platform TIKTOK) and once for the IG-trial carry-over (platform INSTAGRAM).
  prismaMock.postTarget.findMany.mockImplementation(
    async ({ where }: { where: { connectedAccount?: { platform?: string } } }) => {
      const platform = where?.connectedAccount?.platform;
      if (platform === "TIKTOK") return [SAVED_TIKTOK_TARGET];
      if (platform === "INSTAGRAM") return [savedInstagram];
      return [];
    },
  );
  // This post ALREADY has a target (SAVED_TIKTOK_TARGET above) — that is the
  // entire premise of a carry-over test. The count has to say so: the route
  // reads it for the blank-draft-finalize approval trigger (which must NOT fire
  // on an established post) and again for the enqueue guard. Leaving it
  // unimplemented made the fake contradict its own fixture.
  prismaMock.postTarget.count.mockResolvedValue(1);

  // Run the transaction body against a tx whose createMany we can inspect.
  // The retarget now re-reads the parent under a FOR UPDATE lock and CAS-checks
  // status + publishJobId before delete+createMany; provide that tx surface. The
  // re-read is EDITABLE + unclaimed (SCHEDULED, publishJobId matches the
  // undefined on the findFirst post) and no target is live, so the replacement
  // still runs and the carry-over assertions below hold.
  prismaMock.$transaction.mockImplementation(
    async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        $queryRaw: vi.fn(),
        scheduledPost: {
          findUnique: vi.fn(async () => ({
            publishTransport: null,
            status: "SCHEDULED",
            publishJobId: undefined,
          })),
          // The parent write is folded into this FOR UPDATE transaction. Return a
          // row WITHOUT scheduledAt so the pure-retarget C2 re-arm leaves
          // effectiveScheduledAt undefined (no publish job needed here).
          update: vi.fn(async () => ({
            id: POST_ID,
            userId: USER_ID,
            status: "SCHEDULED",
            campaignId: null,
          })),
          updateMany: vi.fn(async () => ({ count: 1 })),
        },
        campaign: {
          findUnique: async () => null,
          findFirst: async () => null,
        },
        postTarget: {
          count: prismaMock.postTarget.count,
          deleteMany: vi.fn(),
          createMany: createManyMock,
          update: targetUpdateMock,
          // Live-target scan (status ∈ PUBLISHING/PUBLISHED) — none here.
          findMany: prismaMock.postTarget.findMany,
        },
      }),
  );
});

const igRow = () => (createManyMock.mock.calls[0][0].data as Array<Record<string, unknown>>).find(r => r.connectedAccountId === IG_ID);

describe("PATCH /api/posts/[id]: Boosted trial reel carry-over on an accounts-only save", () => {
  it("keeps a saved trial reel and re-checks its eligibility", async () => {
    const res = await PATCH(makeReq({ postToAccountIds: [TT_ID, IG_ID] }), { params });
    expect(res.status).toBe(200);
    expect(igRow()).toMatchObject({ igFacebookCrosspost: true, swelloTrialReel: true });
    expect(lockInstagram).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ accountIds: [IG_ID], settings: expect.objectContaining({ [IG_ID]: { mode: "SWELLO", facebookCrosspost: true, trialReel: true } }) }));
  });
  it("never resurrects a trial reel on a standard Reel", async () => {
    savedInstagram = { ...savedInstagram, swelloTrialReel: null };
    const res = await PATCH(makeReq({ postToAccountIds: [TT_ID, IG_ID] }), { params });
    expect(res.status).toBe(200);
    expect(igRow()).toMatchObject({ igFacebookCrosspost: true, swelloTrialReel: null });
  });
});

describe("PATCH /api/posts/[id]: settings-only trial reel save (D5)", () => {
  const body = { instagramSettings: { [IG_ID]: { mode: "SWELLO", facebookCrosspost: false, trialReel: true } } };
  const igTarget = { id: "t-ig", connectedAccountId: IG_ID, status: "SCHEDULED", connectedAccount: { id: IG_ID, platform: "INSTAGRAM", username: "kentinvests" } };
  beforeEach(() => {
    // The post already targets this Instagram account (settings-only edit).
    const byPlatform = prismaMock.postTarget.findMany.getMockImplementation()!;
    prismaMock.postTarget.findMany.mockImplementation(async (args: { where: { connectedAccount?: { platform?: string } } }) =>
      args?.where?.connectedAccount?.platform ? byPlatform(args) : [igTarget]);
  });
  it("locks the trial reel's eligibility before writing any target", async () => {
    // (The fake stops after the target writes; they are what this test reads.)
    await PATCH(makeReq(body), { params });
    expect(lockInstagram).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ accountIds: [IG_ID], scheduledPostId: POST_ID, settings: body.instagramSettings }));
    expect(targetUpdateMock).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ swelloTrialReel: true, igFacebookCrosspost: false }) }));
  });
  it("refuses an ineligible trial reel with 409 and writes nothing", async () => {
    lockInstagram.mockRejectedValueOnce(new SwelloTikTokSettingsRefusal());
    const res = await PATCH(makeReq(body), { params });
    expect(res.status).toBe(409);
    expect(lockInstagram).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ accountIds: [IG_ID] }));
    expect(targetUpdateMock).not.toHaveBeenCalled();
  });
  // N6: a cancel takes its own parent-CAS branch (route.ts `if (cancelsPost)`),
  // so its settings land on the later settings-only path ("Settings-only
  // update path"). That path's own trial reel lock is the only one it meets.
  it("N6: a cancel carrying a trial reel meets the settings-only lock and is refused when ineligible", async () => {
    prismaMock.scheduledPost.findUnique.mockResolvedValue({ id: POST_ID, userId: USER_ID, status: "CANCELLED", campaignId: null, publishTransport: null });
    lockInstagram.mockRejectedValueOnce(new SwelloTikTokSettingsRefusal());
    const res = await PATCH(makeReq({ ...body, status: "CANCELLED" }), { params });
    expect(lockInstagram).toHaveBeenCalledOnce();
    expect(lockInstagram).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ accountIds: [IG_ID], scheduledPostId: POST_ID, settings: body.instagramSettings }));
    expect(res.status).toBe(409);
    expect(targetUpdateMock).not.toHaveBeenCalled();
  });
  // The other branch that skips the CAS settings write, a creator revision,
  // cannot carry a trial reel at all: Swello settings with a footage action
  // are refused before any write.
  it("N6: a creator revision with a trial reel is refused 400 before any lock or write", async () => {
    const res = await PATCH(makeReq({ ...body, footageAction: "REQUEST_REVISION" }), { params });
    expect(res.status).toBe(400);
    expect(lockInstagram).not.toHaveBeenCalled();
    expect(targetUpdateMock).not.toHaveBeenCalled();
  });
});
