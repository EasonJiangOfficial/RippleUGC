/**
 * yt-direct — the in-place Post for Me → YOUTUBE_DIRECT conversion, against
 * REAL Postgres (the lane database), so the table's own unique key, the
 * transaction and the advisory lock are the ones production has.
 *
 * lib/connected-account/youtube-direct-connect.ts must:
 *   - update the SAME ConnectedAccount row (same id), so the PostTarget (a
 *     deferred quota retry), the PlatformPost and the campaign link it owns
 *     stay attached;
 *   - store the Google tokens AES-256-GCM encrypted;
 *   - keep the PFM `providerAccountId` (in-flight PFM targets settle by it);
 *   - refuse a channel that is live on ANOTHER user, writing nothing;
 *   - let only one of two concurrent connects of the same channel by two
 *     different users win.
 *
 * DB-BACKED: runs only through the sealed stack:
 *   QA_LANE=<lane> scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts <this file>
 * Everything it writes is keyed `ytd-test-*` and removed in afterAll.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encrypt";
import { saveYouTubeDirectConnection } from "@/lib/connected-account/youtube-direct-connect";

const U1 = "ytd-test-user-1";
const U2 = "ytd-test-user-2";
const ALL_USERS = [U1, U2];
const CAMP = "ytd-test-campaign";
const ROW = "ytd-test-pfm-row";
const POST = "ytd-test-post";
const CHANNEL = "UCytdtestaaaaaaaaaaaaaaa";
const DEFERRED = new Date("2026-10-17T07:05:00Z");

async function cleanup() {
  await prisma.postTarget.deleteMany({ where: { scheduledPostId: POST } });
  await prisma.scheduledPost.deleteMany({ where: { id: POST } });
  await prisma.platformPost.deleteMany({ where: { connectedAccount: { userId: { in: ALL_USERS } } } });
  await prisma.connectedAccount.deleteMany({ where: { userId: { in: ALL_USERS } } });
  await prisma.campaign.deleteMany({ where: { id: CAMP } });
  await prisma.user.deleteMany({ where: { id: { in: ALL_USERS } } });
}

const connect = (userId: string, over: Partial<Parameters<typeof saveYouTubeDirectConnection>[0]> = {}) =>
  saveYouTubeDirectConnection({
    userId,
    channelId: CHANNEL,
    username: "Direct Title",
    accessToken: "ya29.qa-access",
    refreshToken: "1//qa-refresh",
    expiresIn: 3600,
    campaignId: null,
    ...over,
  });

describe("yt-direct: in-place conversion on real Postgres", () => {
  beforeAll(async () => {
    await cleanup();
    await prisma.user.createMany({ data: ALL_USERS.map((id) => ({ id, email: `${id}@example.test` })) });
    await prisma.campaign.create({ data: { id: CAMP, userId: U1, name: "ytd test deal" } });
  });

  beforeEach(async () => {
    await prisma.postTarget.deleteMany({ where: { scheduledPostId: POST } });
    await prisma.scheduledPost.deleteMany({ where: { id: POST } });
    await prisma.platformPost.deleteMany({ where: { connectedAccount: { userId: { in: ALL_USERS } } } });
    await prisma.connectedAccount.deleteMany({ where: { userId: { in: ALL_USERS } } });
    // The shape every production PFM YouTube row has (measured 2026-10-16):
    // platformUserId = the UC channel id, providerAccountId = spc_…
    await prisma.connectedAccount.create({
      data: {
        id: ROW,
        userId: U1,
        campaignId: CAMP,
        platform: "YOUTUBE",
        platformUserId: CHANNEL,
        username: "Old Title",
        provider: "POST_FOR_ME",
        providerAccountId: "spc_ytdtest",
        providerPlatformSlug: "youtube",
        accessToken: "gcm:00:00:00",
        needsReauthAt: new Date(),
      },
    });
    await prisma.platformPost.create({
      data: {
        connectedAccountId: ROW,
        platformPostId: "ytdTestVid1",
        platform: "YOUTUBE",
        viewCount: 42,
        postedAt: new Date("2026-10-01T00:00:00Z"),
      },
    });
    await prisma.scheduledPost.create({
      data: {
        id: POST,
        userId: U1,
        campaignId: CAMP,
        description: "ytd test",
        scheduledAt: new Date("2026-10-16T22:00:00Z"),
        status: "FAILED",
      },
    });
    await prisma.postTarget.create({
      data: {
        scheduledPostId: POST,
        connectedAccountId: ROW,
        status: "FAILED",
        autoRetryAt: DEFERRED,
        providerPostId: "sp_ytdtest_pfm",
        youtubePrivacy: "public",
        youtubeMadeForKids: false,
      },
    });
  });

  afterAll(async () => {
    await cleanup();
    await prisma.$disconnect();
  });

  it("converts the SAME row and keeps the deferred retry, the post history and the deal on it", async () => {
    const res = await connect(U1);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.account.id).toBe(ROW);
    expect(res.convertedFrom).toBe("POST_FOR_ME");

    const rows = await prisma.connectedAccount.findMany({ where: { userId: U1, platform: "YOUTUBE" } });
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row).toMatchObject({
      id: ROW,
      provider: "YOUTUBE_DIRECT",
      providerAccountId: "spc_ytdtest",
      campaignId: CAMP,
      username: "Direct Title",
      needsReauthAt: null,
      disconnectedAt: null,
    });
    expect(row.accessToken.startsWith("gcm:")).toBe(true);
    expect(row.accessToken).not.toContain("ya29");
    expect(decrypt(row.accessToken)).toBe("ya29.qa-access");
    expect(decrypt(row.refreshToken!)).toBe("1//qa-refresh");

    const target = await prisma.postTarget.findFirst({ where: { scheduledPostId: POST } });
    expect(target).toMatchObject({ connectedAccountId: ROW, status: "FAILED", autoRetryAt: DEFERRED });
    expect(await prisma.platformPost.count({ where: { connectedAccountId: ROW } })).toBe(1);
  });

  it("refuses the channel for ANOTHER user while it is live on this one, writing nothing", async () => {
    const res = await connect(U2);
    expect(res).toEqual({ ok: false, reason: "account_in_use" });
    expect(await prisma.connectedAccount.count({ where: { userId: U2 } })).toBe(0);
    const row = await prisma.connectedAccount.findUnique({ where: { id: ROW } });
    expect(row!.provider).toBe("POST_FOR_ME");
  });

  // The lane's Prisma pool runs one transaction at a time, so two calls through
  // the shared client can never interleave. The OTHER user's connect therefore
  // runs on its own client and connection, as the helper's own steps: take the
  // channel lock, write its row, and hold the transaction open. Measured: with
  // the lock line removed from the helper this test goes red (two live rows).
  it("a connect racing another user's in-flight connect waits for it, then refuses", async () => {
    const fresh = "UCytdtestbbbbbbbbbbbbbbb";
    const other = new PrismaClient();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let signalLocked!: () => void;
    const locked = new Promise<void>((r) => (signalLocked = r));
    try {
      const otherTx = other.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('youtube-direct-connect'), hashtext(${fresh}))`;
          await tx.connectedAccount.create({
            data: {
              userId: U2,
              platform: "YOUTUBE",
              platformUserId: fresh,
              username: "racer",
              provider: "YOUTUBE_DIRECT",
              accessToken: "gcm:00:00:00",
            },
          });
          signalLocked();
          await held;
        },
        { timeout: 15_000 },
      );
      await locked;
      const mine = connect(U1, { channelId: fresh });
      await new Promise((r) => setTimeout(r, 400));
      release();
      await otherTx;

      expect(await mine).toEqual({ ok: false, reason: "account_in_use" });
      expect(
        await prisma.connectedAccount.count({ where: { platformUserId: fresh, disconnectedAt: null } }),
      ).toBe(1);
    } finally {
      release?.();
      await other.$disconnect();
    }
  });
});
