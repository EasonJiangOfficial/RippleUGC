/**
 * Regression test for PATCH /api/posts/[id] — TikTok settings carry-over.
 *
 * Bug: opening a scheduled post that already has a TikTok target and toggling
 * another platform on (e.g. enabling YouTube) resends the TikTok accountId in
 * `postToAccountIds` but NOT its `tiktokSettings`. The target-rebuild validated
 * settings from the request body only, so it wrongly 400'd with "requires
 * privacy + interaction settings" and the delete+recreate would have wiped the
 * saved settings.
 *
 * These tests drive the real PATCH handler (heavy deps mocked) and assert that
 * the settings already saved on the TikTok target are carried over when the
 * body omits them — and that the recreated rows keep those settings.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { requireSessionMock, prismaMock, createManyMock } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  createManyMock: vi.fn(),
  prismaMock: {
    scheduledPost: { findFirst: vi.fn(), update: vi.fn() },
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

import { PATCH } from "@/app/api/posts/[id]/route";

const USER_ID = "user-1";
const POST_ID = "post-1";
const TT_ID = "acct-tiktok";
const YT_ID = "acct-youtube";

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
  prismaMock.connectedAccount.findMany.mockResolvedValue([
    { id: TT_ID, platform: "TIKTOK", username: "writingwitheason" },
    { id: YT_ID, platform: "YOUTUBE", username: "writingwitheason" },
  ]);

  // The route queries postTarget.findMany twice: once for the TikTok carry-over
  // (platform TIKTOK) and once for the IG-trial carry-over (platform INSTAGRAM).
  prismaMock.postTarget.findMany.mockImplementation(
    async ({ where }: { where: { connectedAccount?: { platform?: string } } }) => {
      const platform = where?.connectedAccount?.platform;
      if (platform === "TIKTOK") return [SAVED_TIKTOK_TARGET];
      return []; // INSTAGRAM (or anything else)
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
        },
        campaign: {
          findUnique: async () => null,
          findFirst: async () => null,
        },
        postTarget: {
          count: prismaMock.postTarget.count,
          deleteMany: vi.fn(),
          createMany: createManyMock,
          // Live-target scan (status ∈ PUBLISHING/PUBLISHED) — none here.
          findMany: prismaMock.postTarget.findMany,
        },
      }),
  );
});

describe("PATCH /api/posts/[id] — TikTok settings carry-over on an accounts-only edit", () => {
  it("does NOT 400 when enabling YouTube without re-sending the TikTok settings", async () => {
    const res = await PATCH(
      makeReq({ postToAccountIds: [TT_ID, YT_ID] }), // no tiktokSettings
      { params },
    );
    expect(res.status).toBe(200);
  });

  it("recreates the TikTok target with the previously-saved settings", async () => {
    await PATCH(makeReq({ postToAccountIds: [TT_ID, YT_ID] }), { params });

    expect(createManyMock).toHaveBeenCalledTimes(1);
    const rows = createManyMock.mock.calls[0][0].data as Array<{
      connectedAccountId: string;
      tiktokPrivacyLevel?: string;
      tiktokAllowComment?: boolean;
      tiktokAllowStitch?: boolean;
    }>;
    const ttRow = rows.find((r) => r.connectedAccountId === TT_ID);
    expect(ttRow?.tiktokPrivacyLevel).toBe("PUBLIC_TO_EVERYONE");
    expect(ttRow?.tiktokAllowComment).toBe(true);
    expect(ttRow?.tiktokAllowStitch).toBe(true);
  });

  it("body settings still win when the TikTok section IS edited", async () => {
    await PATCH(
      makeReq({
        postToAccountIds: [TT_ID, YT_ID],
        tiktokSettings: {
          [TT_ID]: {
            privacyLevel: "SELF_ONLY",
            allowComment: false,
            allowDuet: false,
            allowStitch: false,
            disclosureEnabled: false,
            isBrandOrganic: false,
            isBrandedContent: false,
          },
        },
      }),
      { params },
    );
    const rows = createManyMock.mock.calls[0][0].data as Array<{
      connectedAccountId: string;
      tiktokPrivacyLevel?: string;
    }>;
    const ttRow = rows.find((r) => r.connectedAccountId === TT_ID);
    expect(ttRow?.tiktokPrivacyLevel).toBe("SELF_ONLY");
  });
});

describe("PATCH /api/posts/[id] — a boosted YouTube target's NULL title carries over (it follows the caption)", () => {
  const priorYouTube = (youtubeTitle: string | null) => ({ connectedAccountId: YT_ID, swelloUseAccountDefaults: true, youtubeTitle, youtubePrivacy: null, youtubeCategoryId: null, youtubeMadeForKids: false, tiktokSoundUrl: null });
  const withPriorYouTube = (prior: ReturnType<typeof priorYouTube>) => prismaMock.postTarget.findMany.mockImplementation(
    async ({ where }: { where: { connectedAccount?: { platform?: string | { in: string[] } } } }) => {
      const platform = where?.connectedAccount?.platform;
      const wanted = typeof platform === "string" ? [platform] : platform?.in ?? [];
      return [...(wanted.includes("TIKTOK") ? [SAVED_TIKTOK_TARGET] : []), ...(wanted.includes("YOUTUBE") ? [prior] : [])];
    },
  );
  const youtubeRow = () => (createManyMock.mock.calls[0][0].data as Array<Record<string, unknown>>).find(r => r.connectedAccountId === YT_ID);

  it("an accounts-only edit keeps consent with a NULL title instead of refusing", async () => {
    withPriorYouTube(priorYouTube(null));
    prismaMock.video.findFirst.mockResolvedValue({ filename: "clip-3.mp4" });
    const res = await PATCH(makeReq({ postToAccountIds: [TT_ID, YT_ID] }), { params });
    expect(res.status).toBe(200);
    expect(youtubeRow()).toMatchObject({ swelloUseAccountDefaults: true, youtubeTitle: null, youtubeMadeForKids: false });
  });

  it("a stored title of its own is still carried", async () => {
    withPriorYouTube(priorYouTube("My own title"));
    prismaMock.video.findFirst.mockResolvedValue({ filename: "clip-3.mp4" });
    const res = await PATCH(makeReq({ postToAccountIds: [TT_ID, YT_ID] }), { params });
    expect(res.status).toBe(200);
    expect(youtubeRow()).toMatchObject({ swelloUseAccountDefaults: true, youtubeTitle: "My own title" });
  });

  it("a carried title equal to the caption-derived one is stored NULL, so it follows again", async () => {
    withPriorYouTube(priorYouTube("a real post"));
    prismaMock.video.findFirst.mockResolvedValue({ filename: "clip-3.mp4" });
    expect((await PATCH(makeReq({ postToAccountIds: [TT_ID, YT_ID] }), { params })).status).toBe(200);
    expect(youtubeRow()).toMatchObject({ youtubeTitle: null });
    // The derivation read the post's own video, scoped to its owner.
    expect(prismaMock.video.findFirst).toHaveBeenCalledWith({ where: { id: "vid-1", userId: USER_ID }, select: { filename: true } });
  });
});
