import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { canonicalSwelloRequest } from "@/lib/swello/operation-journal";
import { makeTestPrisma } from "./db";
vi.mock("@/lib/prisma", async () => ({
  prisma: (await import("./db")).makeTestPrisma(),
}));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: vi.fn(
    async () => "https://storage.example.invalid/final?signature=synthetic",
  ),
}));
vi.mock("@/lib/inspiration/thumbnail-mirror", () => ({
  mirrorThumbnails: vi.fn(async (items: unknown[]) => items.map(() => null)),
  platformPostThumbnailFields: () => ({}),
}));
import { prisma as appDb } from "@/lib/prisma";
import { authorizeSwelloSchedule } from "@/lib/swello/authorization";
import { syncSwelloPostStatuses } from "@/lib/swello/status-sync";
const db = makeTestPrisma();
const uid = "swello-link-user",
  admin = "swello-link-admin",
  cid = "swello-link-campaign",
  pid = "swello-link-post",
  vid = "swello-link-video",
  cmid = "swello-link-creator";
// Relative, never a fixed date: the feed freezes views after the 14-day window,
// so a fixed 2026-09-07 fixture silently aged out of the metrics path on
// 2026-09-22 and two tests went red with no code change.
const posted = new Date(Date.now() - 3_600_000).toISOString();
async function clear() {
  await db.platformPost.deleteMany({
    where: { connectedAccountId: { startsWith: "swello-link-account-" } },
  });
  await db.swelloOperation.deleteMany({ where: { scheduledPostId: pid } });
  await db.scheduledPost.deleteMany({ where: { id: { startsWith: pid } } });
  await db.video.deleteMany({ where: { id: vid } });
  await db.swelloAccountMapping.deleteMany({
    where: { creatorMappingId: cmid },
  });
  await db.swelloCreatorMapping.deleteMany({ where: { id: cmid } });
  await db.connectedAccount.deleteMany({
    where: { id: { startsWith: "swello-link-account-" } },
  });
  await db.campaign.deleteMany({ where: { id: cid } });
  await db.creditLedgerEntry.deleteMany({ where: { userId: uid } });
  await db.creditAccount.deleteMany({ where: { userId: uid } });
  await db.user.deleteMany({ where: { id: { in: [uid, admin] } } });
}
beforeEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.stubEnv("SWELLO_STATUS_SYNC_ENABLED", "true");
  vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
  vi.stubEnv("SWELLO_API_KEY", "synthetic");
  await clear();
  await db.creditKillSwitch.upsert({
    where: { id: "default" },
    create: { id: "default", engaged: false },
    update: { engaged: false },
  });
  await db.user.createMany({
    data: [
      {
        id: uid,
        email: `${uid}@example.invalid`,
        role: "CREATOR",
        plan: "PRO",
        trialDecisionMade: true,
      },
      {
        id: admin,
        email: `${admin}@example.invalid`,
        role: "BRAND",
        adminRole: "ADMIN",
      },
    ],
  });
  await db.campaign.create({
    data: {
      id: cid,
      userId: uid,
      name: "status fixture",
      fulfilment: "BOOSTED",
    },
  });
  await db.swelloCreatorMapping.create({
    data: {
      id: cmid,
      creatorUserId: uid,
      campaignId: cid,
      remoteCreatorId: 8100,
      verifiedByUserId: admin,
    },
  });
  await db.video.create({
    data: {
      id: vid,
      userId: uid,
      filename: "final.mp4",
      storagePath: "fixtures/status.mp4",
      sizeBytes: 1000,
      mimeType: "video/mp4",
    },
  });
  await db.scheduledPost.create({
    data: {
      id: pid,
      userId: uid,
      campaignId: cid,
      videoId: vid,
      description: "fixture",
      premiumRail: true,
      scheduledAt: new Date(Date.now() + 86_400_000),
    },
  });
  for (const remote of [8101, 8102]) {
    const id = `swello-link-account-${remote}`;
    await db.connectedAccount.create({
      data: {
        id,
        userId: uid,
        campaignId: cid,
        platform: "INSTAGRAM",
        platformUserId: `partner:swello:${remote}`,
        username: "fixture",
        provider: "PARTNER",
        providerAccountId: String(remote),
        accessToken: "",
      },
    });
    await db.swelloAccountMapping.create({
      data: {
        id: `${id}-map`,
        creatorMappingId: cmid,
        connectedAccountId: id,
        remoteAccountId: remote,
        platform: "INSTAGRAM",
        schedulable: true,
        observedAt: new Date(),
      },
    });
    await db.postTarget.create({
      data: { scheduledPostId: pid, connectedAccountId: id },
    });
  }
  const { postCreditEntryInTx } = await import("@/lib/credits/ledger");
  const account = await db.creditAccount.create({ data: { userId: uid } });
  await db.$transaction((tx) =>
    postCreditEntryInTx(tx, {
      creditAccountId: account.id,
      type: "GRANT",
      amountCredits: 10,
      idempotencyKey: `${uid}-grant`,
    }),
  );
  await authorizeSwelloSchedule({
    userId: uid,
    scheduledPostId: pid,
    revision: 1,
    transport: "SWELLO",
  });
  for (const op of await db.swelloOperation.findMany({
    where: { scheduledPostId: pid },
  })) {
    await db.swelloOperation.update({
      where: { id: op.id },
      data: {
        state: "RECEIPT_CONFIRMED",
        firstAttemptAt: new Date(),
        attemptToken: "synthetic",
        remoteContentId: op.remoteAccountId + 100,
        remotePostId: `instagram_${op.remoteAccountId}`,
        receiptConfirmedAt: new Date(),
      },
    });
  }
});
afterAll(async () => {
  await clear();
  await Promise.all([db.$disconnect(), appDb.$disconnect()]);
  vi.unstubAllEnvs();
});
type Row = Record<string, unknown>;
// B10 (spec §4, 1ac9da9bf): status sync reads ONE since-bounded feed for the
// whole batch and never sends the undocumented client_reference filter. The
// fake is that feed: every schedule of the fixture post, one row each.
function provider(change: (row: Row) => Row = (row) => row) {
  return vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
    expect(init?.method).toBe("GET");
    expect(new URL(String(url)).searchParams.get("client_reference")).toBeNull();
    const ops = await db.swelloOperation.findMany({
      where: { scheduledPostId: pid, action: "SCHEDULE" },
      orderBy: { id: "asc" },
    });
    const rows = ops.map((op) =>
      change({
        object: "post",
        id: op.remotePostId,
        platform: "instagram",
        account: "fixture",
        account_id: op.remoteAccountId,
        content_id: op.remoteContentId,
        client_reference: op.clientReference,
        status: "posted",
        url: "https://www.instagram.com/reel/fixture/?token=do-not-store",
        posted_at: posted,
        stats: null,
      }),
    );
    return new Response(
      JSON.stringify({
        data: {
          object: "list",
          total: rows.length,
          has_more: false,
          next_cursor: null,
          metrics_as_of: null,
          posts: rows,
        },
      }),
    );
  });
}

import {
  linkSwelloPlatformPostInTx,
  reconcileSwelloPlatformPostLinks,
} from "@/lib/swello/platform-post-link";
import { isVerifiedSwelloMetricsOriginInTx } from "@/lib/swello/boosted-metrics-origin";
import {
  persistBoostedFeedPage,
  readBoostedFeedSyncState,
} from "@/lib/sync/boosted-feed-refresh";
import * as thumbnails from "@/lib/inspiration/thumbnail-mirror";

async function tracked(nativeId = "fixture", extra = {}) {
  return db.platformPost.create({
    data: {
      connectedAccountId: "swello-link-account-8101",
      platform: "INSTAGRAM",
      platformPostId: nativeId,
      permalinkUrl: "https://www.instagram.com/p/fixture/",
      postedAt: new Date(posted),
      viewCount: 321,
      paymentPerVideoSnapshot: "1.25",
      ...extra,
    },
  });
}
async function link() {
  const op = await db.swelloOperation.findFirstOrThrow({
    where: { scheduledPostId: pid, remoteAccountId: 8101 },
  });
  return db.$transaction((tx) =>
    linkSwelloPlatformPostInTx(tx, op.id, op.version),
  );
}
// Synthetic historical receipts exercise read-side identity support, not new
// scheduling authority: the producer remains Instagram-only.
async function platformReceipt(platform: "TIKTOK" | "YOUTUBE" | "FACEBOOK", url: string) {
  await db.connectedAccount.updateMany({ where: { campaignId: cid }, data: { platform } });
  await db.swelloAccountMapping.updateMany({ where: { creatorMappingId: cmid }, data: { platform } });
  for (const op of await db.swelloOperation.findMany({ where: { scheduledPostId: pid } })) {
    const stamp = op.authorizationSnapshot as Prisma.JsonObject;
    const source = stamp.source as Prisma.JsonObject;
    const nextSource = { ...source, targets: (source.targets as Prisma.JsonObject[]).map(target => ({ ...target, platform })) };
    await db.swelloOperation.update({ where: { id: op.id }, data: {
      authorizationSnapshot: { ...stamp, source: nextSource, sourceHash: createHash("sha256").update(canonicalSwelloRequest(nextSource)).digest("hex") },
      remotePostId: `${platform.toLowerCase()}_${op.remoteAccountId}`, remoteStatus: "posted", remoteUrl: url, remotePostedAt: new Date(posted),
    } });
    await db.postTarget.updateMany({ where: { scheduledPostId: pid, connectedAccountId: `swello-link-account-${op.remoteAccountId}` }, data: { status: "PUBLISHED", providerPostId: `${platform.toLowerCase()}_${op.remoteAccountId}`, publishedAt: new Date(posted) } });
  }
}
it.each([
  ["TIKTOK", "7669020955728989458", "https://www.tiktok.com/@fixture/video/7669020955728989458", "https://tiktok.com/@fixture/video/7669020955728989458/"],
  ["YOUTUBE", "AbCdEf123_-", "https://www.youtube.com/watch?v=AbCdEf123_-", "https://youtube.com/shorts/AbCdEf123_-/"],
] as const)("links %s aliases and preserves native identity and measured facts", async (platform, nativeId, remoteUrl, permalinkUrl) => {
  await platformReceipt(platform, remoteUrl);
  const row = await tracked(nativeId, { platform, permalinkUrl });
  expect(await link()).toBe(true);
  expect(await db.$transaction(tx => isVerifiedSwelloMetricsOriginInTx(tx, row.id))).toBe(true);
  expect(await db.platformPost.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ platformPostId: nativeId, viewCount: 321, postedAt: new Date(posted) });
  expect(await link()).toBe(true);
  expect(await db.postViewSnapshot.count({ where: { platformPostId: row.id } })).toBe(0);
});
it.each(["wrong-platform", "wrong-account", "collision", "disconnected", "cancelled"])("refuses YouTube %s binding", async kind => {
  const url = "https://youtube.com/watch?v=AbCdEf123_-";
  await platformReceipt("YOUTUBE", url);
  await tracked("AbCdEf123_-", { platform: kind === "wrong-platform" ? "TIKTOK" : "YOUTUBE", permalinkUrl: url, ...(kind === "wrong-account" ? { connectedAccountId: "swello-link-account-8102" } : {}) });
  if (kind === "collision") await tracked("other-native-id", { platform: "YOUTUBE", permalinkUrl: url });
  if (kind === "disconnected") await db.connectedAccount.update({ where: { id: "swello-link-account-8101" }, data: { disconnectedAt: new Date() } });
  if (kind === "cancelled") await db.scheduledPost.update({ where: { id: pid }, data: { status: "CANCELLED" } });
  expect(await link()).toBe(false);
});
it("refuses Facebook without a verified page binding", async () => {
  await platformReceipt("FACEBOOK", "https://facebook.com/reel/123");
  const row = await tracked("123", { platform: "FACEBOOK", permalinkUrl: "https://facebook.com/reel/123" });
  expect(await link()).toBe(false);
  expect(await db.$transaction(tx => isVerifiedSwelloMetricsOriginInTx(tx, row.id))).toBe(false);
});
it("links the unique existing video without changing any metrics, original date, pay or manual flags", async () => {
  const row = await tracked("998877", {
    viewsFrozen: true,
    manualEarningsOverride: "7.50",
    excludeFromEarnings: true,
    markedIrrelevantAt: new Date(),
    viewsSyncedAt: new Date(posted),
  });
  await syncSwelloPostStatuses({ fetch: provider() });
  expect(
    (await db.platformPost.findUniqueOrThrow({ where: { id: row.id } }))
      .scheduledPostTargetId,
  ).toBeTruthy();
  expect(await link()).toBe(true);
  const after = await db.platformPost.findUniqueOrThrow({
    where: { id: row.id },
  });
  expect({
    ...after,
    scheduledPostTargetId: row.scheduledPostTargetId,
    updatedAt: row.updatedAt,
  }).toEqual(row);
  expect(after.scheduledPostTargetId).toBeTruthy();
  expect(
    (
      await db.postTarget.findUniqueOrThrow({
        where: { id: after.scheduledPostTargetId! },
      })
    ).platformPostId,
  ).toBe("998877");
  expect(
    await db.postViewSnapshot.count({ where: { platformPostId: row.id } }),
  ).toBe(0);
});
it("does not mint a missing tracking row", async () => {
  await syncSwelloPostStatuses({ fetch: provider() });
  expect(await link()).toBe(false);
  expect(
    await db.platformPost.count({
      where: { connectedAccountId: { startsWith: "swello-link-account-" } },
    }),
  ).toBe(0);
});
it("refuses ambiguous duplicate native/permalink rows", async () => {
  await tracked();
  await tracked("998877");
  await syncSwelloPostStatuses({ fetch: provider() });
  expect(await link()).toBe(false);
  expect(
    await db.platformPost.count({
      where: {
        connectedAccountId: { startsWith: "swello-link-account-" },
        scheduledPostTargetId: { not: null },
      },
    }),
  ).toBe(0);
});
it.each([
  "foreignAccount",
  "foreignUrl",
  "nullUrl",
  "cancel",
  "rebind",
  "targetNative",
])("refuses %s linkage", async (kind) => {
  await syncSwelloPostStatuses({
    fetch: provider((row) =>
      kind === "nullUrl" ? { ...row, url: null } : row,
    ),
  });
  await tracked(
    "998877",
    kind === "foreignAccount"
      ? { connectedAccountId: "swello-link-account-8102" }
      : kind === "foreignUrl"
        ? { permalinkUrl: "https://www.instagram.com/reel/other/" }
        : {},
  );
  const op = await db.swelloOperation.findFirstOrThrow({
    where: { scheduledPostId: pid, remoteAccountId: 8101 },
  });
  if (kind === "cancel")
    await db.swelloOperation.create({
      data: {
        scheduledPostId: pid,
        accountMappingId: op.accountMappingId,
        action: "CANCEL",
        revision: 1,
        requestBody: {},
        requestHash: "synthetic",
        clientReference: "stop-link",
        idempotencyKey: "stop-link",
        remoteAccountId: 8101,
        state: "INTENT",
      },
    });
  if (kind === "rebind")
    await db.swelloAccountMapping.update({
      where: { id: op.accountMappingId },
      data: { remoteAccountId: 9999 },
    });
  if (kind === "targetNative")
    await db.postTarget.updateMany({
      where: {
        scheduledPostId: pid,
        connectedAccountId: "swello-link-account-8101",
      },
      data: { platformPostId: "foreign" },
    });
  expect(await link()).toBe(false);
});
it("reconciles late feed rows locally, without polling settled remote posts", async () => {
  await syncSwelloPostStatuses({ fetch: provider() });
  const row = await tracked();
  expect(
    await reconcileSwelloPlatformPostLinks({
      deadline: Date.now() + 10000,
      shouldContinue: () => true,
    }),
  ).toBe(1);
  expect(
    (await db.platformPost.findUniqueOrThrow({ where: { id: row.id } }))
      .scheduledPostTargetId,
  ).toBeTruthy();
});
it("rotates missing late-feed matches fairly and never overwrites a future cooldown", async () => {
  await syncSwelloPostStatuses({ fetch: provider() });
  await db.swelloOperation.updateMany({
    where: { scheduledPostId: pid },
    data: { statusCheckedAt: null },
  });
  const first = await db.swelloOperation.findFirstOrThrow({
    where: { scheduledPostId: pid },
    orderBy: { id: "asc" },
  });
  const other = await db.swelloOperation.findFirstOrThrow({
    where: { scheduledPostId: pid, id: { not: first.id } },
  });
  const row = await tracked("fixture", {
    connectedAccountId: `swello-link-account-${other.remoteAccountId}`,
  });
  expect(
    await reconcileSwelloPlatformPostLinks({
      deadline: Date.now() + 10000,
      shouldContinue: () => true,
      limit: 1,
    }),
  ).toBe(0);
  expect(
    await reconcileSwelloPlatformPostLinks({
      deadline: Date.now() + 10000,
      shouldContinue: () => true,
      limit: 1,
    }),
  ).toBe(1);
  expect(
    (await db.platformPost.findUniqueOrThrow({ where: { id: row.id } }))
      .scheduledPostTargetId,
  ).toBeTruthy();
  const future = new Date(Date.now() + 3600000);
  await db.swelloOperation.update({
    where: { id: first.id },
    data: { statusCheckedAt: future },
  });
  await reconcileSwelloPlatformPostLinks({
    deadline: Date.now() + 10000,
    shouldContinue: () => true,
  });
  expect(
    (await db.swelloOperation.findUniqueOrThrow({ where: { id: first.id } }))
      .statusCheckedAt,
  ).toEqual(future);
});
it("disabled, expired deadline and stopped reconciliation make no database calls", async () => {
  const tx = vi.spyOn(appDb, "$transaction");
  vi.stubEnv("SWELLO_STATUS_SYNC_ENABLED", "false");
  await reconcileSwelloPlatformPostLinks({
    deadline: Date.now() + 1000,
    shouldContinue: () => true,
  });
  vi.stubEnv("SWELLO_STATUS_SYNC_ENABLED", "true");
  await reconcileSwelloPlatformPostLinks({
    deadline: 0,
    shouldContinue: () => true,
  });
  await reconcileSwelloPlatformPostLinks({
    deadline: Date.now() + 1000,
    shouldContinue: () => false,
  });
  expect(tx).not.toHaveBeenCalled();
});
async function feed(posts: any[] = [], now = new Date()) {
  const account = await db.connectedAccount.findUniqueOrThrow({
    where: { id: "swello-link-account-8101" },
    include: { campaign: { select: { viewFreezeDays: true } } },
  });
  const state = readBoostedFeedSyncState(account.boostedFeedSyncState) ?? {
    v: 1 as const,
    platform: "INSTAGRAM" as const,
    campaignId: cid,
    handle: account.username,
    pageId: "8101",
    phase: "refresh" as const,
    cursor: null,
    previousCursor: null,
    startDate: null,
    completedAt: now.toISOString(),
    nextSyncAt: now.toISOString(),
    revision: 0,
  };
  return persistBoostedFeedPage({
    account: { ...account, platform: "INSTAGRAM" },
    expected: account.boostedFeedSyncState,
    state,
    page: { posts, cursor: null },
    now,
    siteFreezeDays: 14,
  });
}
it("verified linked Swello rows stay eligible for the existing feed metrics path", async () => {
  const row = await tracked();
  await syncSwelloPostStatuses({ fetch: provider() });
  expect(
    await db.$transaction((tx) =>
      isVerifiedSwelloMetricsOriginInTx(tx, row.id),
    ),
  ).toBe(true);
  const result = await feed([
    {
      id: "fixture",
      sourceId: "998877",
      url: row.permalinkUrl,
      postedAt: row.postedAt,
      caption: null,
      thumbnail: null,
      mediaType: "VIDEO",
      views: 500,
      likes: null,
      comments: null,
      shares: null,
    },
  ]);
  expect(result.updated).toBe(1);
  const after = await db.platformPost.findUniqueOrThrow({
    where: { id: row.id },
  });
  expect(after.viewCount).toBe(500);
  expect(after.paymentPerVideoSnapshot).toEqual(row.paymentPerVideoSnapshot);
  expect(after.postedAt).toEqual(row.postedAt);
});
it("feed guard refuses an unresolved cancellation and preserves frozen/manual facts", async () => {
  const row = await tracked("fixture", {
    viewsFrozen: true,
    manualEarningsOverride: "7.50",
  });
  await syncSwelloPostStatuses({ fetch: provider() });
  await feed([
    {
      id: "fixture",
      sourceId: "998877",
      url: row.permalinkUrl,
      postedAt: row.postedAt,
      caption: null,
      thumbnail: null,
      mediaType: "VIDEO",
      views: 900,
      likes: null,
      comments: null,
      shares: null,
    },
  ]);
  expect(
    (await db.platformPost.findUniqueOrThrow({ where: { id: row.id } }))
      .viewCount,
  ).toBe(321);
  const op = await db.swelloOperation.findFirstOrThrow({
    where: { scheduledPostId: pid, remoteAccountId: 8101 },
  });
  await db.swelloOperation.create({
    data: {
      scheduledPostId: pid,
      accountMappingId: op.accountMappingId,
      action: "CANCEL",
      revision: 1,
      requestBody: {},
      requestHash: "synthetic",
      clientReference: "guard-stop",
      idempotencyKey: "guard-stop",
      remoteAccountId: 8101,
      state: "INTENT",
    },
  });
  expect(
    await db.$transaction((tx) =>
      isVerifiedSwelloMetricsOriginInTx(tx, row.id),
    ),
  ).toBe(false);
});
// Production 2026-10-17: every post with a Change Time / caption edit stayed
// unlinked, so its views and payouts never attached. A settled edit of THIS
// schedule must not block; one still on the wire must, until it settles.
it("an edited post links once its edit settles, and stays on the feed metrics path", async () => {
  const row = await tracked();
  const op = await db.swelloOperation.findFirstOrThrow({
    where: { scheduledPostId: pid, remoteAccountId: 8101 },
  });
  const requestBody = { scheduleOperationId: op.id, patch: { scheduled_for: posted }, platform: "instagram" };
  const edit = await db.swelloOperation.create({
    data: {
      scheduledPostId: pid,
      accountMappingId: op.accountMappingId,
      action: "PATCH",
      revision: 1,
      requestBody,
      requestHash: createHash("sha256").update(canonicalSwelloRequest(requestBody)).digest("hex"),
      clientReference: "edit-link",
      idempotencyKey: "edit-link",
      remoteAccountId: 8101,
      remoteContentId: op.remoteContentId,
      remotePostId: op.remotePostId,
      state: "RECEIPT_PENDING",
    },
  });
  await syncSwelloPostStatuses({ fetch: provider() });
  expect((await db.platformPost.findUniqueOrThrow({ where: { id: row.id } })).scheduledPostTargetId).toBeNull();
  expect(await link()).toBe(false);
  await db.swelloOperation.update({ where: { id: edit.id }, data: { state: "RECEIPT_CONFIRMED", receiptConfirmedAt: new Date() } });
  await db.swelloOperation.updateMany({ where: { scheduledPostId: pid }, data: { statusCheckedAt: null } });
  // The periodic reconcile (every status tick, no age bound) picks it up.
  expect(await reconcileSwelloPlatformPostLinks({ deadline: Date.now() + 10000, shouldContinue: () => true })).toBe(1);
  expect((await db.platformPost.findUniqueOrThrow({ where: { id: row.id } })).scheduledPostTargetId).toBeTruthy();
  expect(await db.$transaction((tx) => isVerifiedSwelloMetricsOriginInTx(tx, row.id))).toBe(true);
  const result = await feed([{ id: "fixture", sourceId: "998877", url: row.permalinkUrl, postedAt: row.postedAt, caption: null, thumbnail: null, mediaType: "VIDEO", views: 700, likes: null, comments: null, shares: null }]);
  expect(result.updated).toBe(1);
  expect((await db.platformPost.findUniqueOrThrow({ where: { id: row.id } })).viewCount).toBe(700);
  // A tampered body (hash no longer matches) is not proof of a settled edit.
  await db.swelloOperation.update({ where: { id: edit.id }, data: { requestBody: { ...requestBody, patch: { caption: "forged" } } } });
  expect(await db.$transaction((tx) => isVerifiedSwelloMetricsOriginInTx(tx, row.id))).toBe(false);
  expect(await link()).toBe(false);
});
it("old linked rows freeze at their original date without rewriting pay or observations", async () => {
  const row = await tracked("fixture", {
    postedAt: new Date("2026-08-01T00:00:00Z"),
    manualEarningsOverride: "7.50",
  });
  await syncSwelloPostStatuses({ fetch: provider() });
  await feed([]);
  const after = await db.platformPost.findUniqueOrThrow({
    where: { id: row.id },
  });
  expect(after.viewsFrozen).toBe(true);
  expect(after.postedAt).toEqual(row.postedAt);
  expect(after.viewCount).toBe(row.viewCount);
  expect(after.manualEarningsOverride).toEqual(row.manualEarningsOverride);
  expect(after.paymentPerVideoSnapshot).toEqual(row.paymentPerVideoSnapshot);
  expect(
    await db.postViewSnapshot.count({ where: { platformPostId: row.id } }),
  ).toBe(0);
});
it("freeze cursor passes twenty invalid origins, then freezes a later valid row and wraps", async () => {
  const row = await tracked("fixture", {
    id: "zz-swello-link-valid",
    postedAt: new Date("2026-08-01T00:00:00Z"),
  });
  await syncSwelloPostStatuses({ fetch: provider() });
  for (let i = 0; i < 20; i++) {
    const postId = `${pid}-invalid-${i}`;
    await db.scheduledPost.create({
      data: {
        id: postId,
        userId: uid,
        campaignId: cid,
        videoId: vid,
        description: "invalid origin fixture",
        scheduledAt: new Date(posted),
        premiumRail: true,
        publishTransport: "SWELLO",
        status: "PUBLISHED",
      },
    });
    const target = await db.postTarget.create({
      data: {
        scheduledPostId: postId,
        connectedAccountId: "swello-link-account-8101",
        status: "PUBLISHED",
      },
    });
    await tracked(`invalid-${i}`, {
      id: `aa-swello-link-${String(i).padStart(2, "0")}`,
      permalinkUrl: null,
      postedAt: new Date("2026-08-01T00:00:00Z"),
      scheduledPostTargetId: target.id,
    });
  }
  await feed();
  let account = await db.connectedAccount.findUniqueOrThrow({
    where: { id: "swello-link-account-8101" },
  });
  expect(
    readBoostedFeedSyncState(account.boostedFeedSyncState)?.swelloFreezeAfterId,
  ).toBe("aa-swello-link-19");
  expect(
    (await db.platformPost.findUniqueOrThrow({ where: { id: row.id } }))
      .viewsFrozen,
  ).toBe(false);
  await feed();
  account = await db.connectedAccount.findUniqueOrThrow({
    where: { id: account.id },
  });
  expect(
    readBoostedFeedSyncState(account.boostedFeedSyncState)?.swelloFreezeAfterId,
  ).toBeNull();
  expect(
    (await db.platformPost.findUniqueOrThrow({ where: { id: row.id } }))
      .viewsFrozen,
  ).toBe(true);
  expect(
    await db.platformPost.count({
      where: { id: { startsWith: "aa-swello-link-" }, viewsFrozen: true },
    }),
  ).toBe(0);
});
it("freeze and checkpoint roll back together when the final account write fails", async () => {
  const row = await tracked("fixture", {
    postedAt: new Date("2026-08-01T00:00:00Z"),
  });
  await syncSwelloPostStatuses({ fetch: provider() });
  const original = appDb.$transaction.bind(appDb);
  const spy = vi.spyOn(appDb, "$transaction").mockImplementation(((
    callback: any,
    options: any,
  ) =>
    original(
      async (tx: any) =>
        callback(
          new Proxy(tx, {
            get(target, property) {
              if (property === "connectedAccount")
                return new Proxy(tx.connectedAccount, {
                  get(delegate, key) {
                    return key === "update"
                      ? async () => {
                          throw new Error("synthetic checkpoint failure");
                        }
                      : Reflect.get(delegate, key);
                  },
                });
              return Reflect.get(target, property);
            },
          }),
        ),
      options,
    )) as any);
  await expect(feed()).rejects.toThrow("synthetic checkpoint failure");
  spy.mockRestore();
  expect(
    (await db.platformPost.findUniqueOrThrow({ where: { id: row.id } }))
      .viewsFrozen,
  ).toBe(false);
  expect(
    (
      await db.connectedAccount.findUniqueOrThrow({
        where: { id: "swello-link-account-8101" },
      })
    ).boostedFeedSyncState,
  ).toBeNull();
});
it("two concurrent feed cycles commit only one freeze checkpoint", async () => {
  const row = await tracked("fixture", {
    postedAt: new Date("2026-08-01T00:00:00Z"),
  });
  await syncSwelloPostStatuses({ fetch: provider() });
  let entered = 0,
    release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.spyOn(thumbnails, "mirrorThumbnails").mockImplementation(async () => {
    if (++entered === 2) release();
    await barrier;
    return [];
  });
  const results = await Promise.all([feed(), feed()]);
  expect(results.filter((r) => r.saved)).toHaveLength(1);
  expect(
    readBoostedFeedSyncState(
      (
        await db.connectedAccount.findUniqueOrThrow({
          where: { id: "swello-link-account-8101" },
        })
      ).boostedFeedSyncState,
    )?.revision,
  ).toBe(1);
  expect(
    (await db.platformPost.findUniqueOrThrow({ where: { id: row.id } }))
      .viewsFrozen,
  ).toBe(true);
});
it("two concurrent link recoverers preserve one identity and no history", async () => {
  await syncSwelloPostStatuses({ fetch: provider() });
  const row = await tracked();
  expect(await Promise.all([link(), link()])).toEqual([true, true]);
  expect(
    await db.platformPost.count({
      where: { connectedAccountId: row.connectedAccountId },
    }),
  ).toBe(1);
  expect(
    await db.postViewSnapshot.count({ where: { platformPostId: row.id } }),
  ).toBe(0);
});

it("refuses a disconnect committed while the linker waits for its account lock", async () => {
  await syncSwelloPostStatuses({ fetch: provider() });
  const row = await tracked();
  let acquired!: () => void, release!: () => void;
  const locked = new Promise<void>((resolve) => {
    acquired = resolve;
  });
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const blocker = db.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM "ConnectedAccount" WHERE id=${row.connectedAccountId} FOR UPDATE`;
      acquired();
      await hold;
      await tx.connectedAccount.update({
        where: { id: row.connectedAccountId },
        data: { disconnectedAt: new Date() },
      });
    },
    { timeout: 10000 },
  );
  await locked;
  const pending = link();
  try {
    await waitForLock("ConnectedAccount");
  } finally {
    release();
  }
  await blocker;
  expect(await pending).toBe(false);
  expect(
    (await db.platformPost.findUniqueOrThrow({ where: { id: row.id } }))
      .scheduledPostTargetId,
  ).toBeNull();
  expect(
    (
      await db.postTarget.findFirstOrThrow({
        where: {
          scheduledPostId: pid,
          connectedAccountId: row.connectedAccountId,
        },
      })
    ).platformPostId,
  ).toBeNull();
});

async function waitForLock(table: string) {
  let waiting = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    const rows = await db.$queryRaw<
      Array<{ count: bigint }>
    >`SELECT COUNT(*) AS count FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE ${`%${table}%`}`;
    if (rows[0].count > BigInt(0)) {
      waiting = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  expect(waiting).toBe(true);
}

it("a mixed linker and feed writer use campaign-before-account ordering without deadlock", async () => {
  await syncSwelloPostStatuses({ fetch: provider() });
  const row = await tracked();
  const op = await db.swelloOperation.findFirstOrThrow({
    where: { scheduledPostId: pid, remoteAccountId: 8101 },
  });
  let acquired!: () => void, release!: () => void;
  const locked = new Promise<void>((resolve) => {
    acquired = resolve;
  });
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const linking = db.$transaction(
    async (tx) => {
      const paused = new Proxy(tx, {
        get(target, property) {
          if (property !== "$queryRaw") return Reflect.get(target, property);
          return async (
            strings: TemplateStringsArray,
            ...values: unknown[]
          ) => {
            const result = await tx.$queryRaw(strings, ...values);
            if (strings.join("").includes('FROM "Campaign"')) {
              acquired();
              await hold;
            }
            return result;
          };
        },
      });
      return linkSwelloPlatformPostInTx(paused, op.id, op.version);
    },
    { timeout: 10000 },
  );
  // Attach rejection handlers before forcing contention, so a detected DB
  // deadlock is a clean assertion failure, never an unhandled rejection.
  const linkedResult = linking.then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
  await locked;
  const refreshing = feed([
    {
      id: "fixture",
      sourceId: "998877",
      url: row.permalinkUrl,
      postedAt: row.postedAt,
      caption: null,
      thumbnail: null,
      mediaType: "VIDEO",
      views: 500,
      likes: null,
      comments: null,
      shares: null,
    },
  ]);
  const feedResult = refreshing.then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
  try {
    await waitForLock("Campaign");
  } finally {
    release();
  }
  expect(await linkedResult).toEqual({ value: true });
  expect(await feedResult).toMatchObject({
    value: { saved: true, updated: 1 },
  });
  const after = await db.platformPost.findUniqueOrThrow({
    where: { id: row.id },
  });
  expect(after.scheduledPostTargetId).toBeTruthy();
  expect(after.viewCount).toBe(500);
  expect(after.postedAt).toEqual(row.postedAt);
  expect(after.paymentPerVideoSnapshot).toEqual(row.paymentPerVideoSnapshot);
});
it("rechecks cancellation after waiting for a real target row lock", async () => {
  await syncSwelloPostStatuses({ fetch: provider() });
  const row = await tracked();
  let locked!: () => void, release!: () => void;
  const acquired = new Promise<void>((resolve) => {
      locked = resolve;
    }),
    hold = new Promise<void>((resolve) => {
      release = resolve;
    });
  const blocker = db.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM "PostTarget" WHERE "scheduledPostId"=${pid} ORDER BY id FOR UPDATE`;
      locked();
      await hold;
      await tx.postTarget.updateMany({
        where: { scheduledPostId: pid },
        data: { status: "CANCELLED" },
      });
    },
    { timeout: 10000 },
  );
  await acquired;
  const pending = link();
  try {
    let waiting = false;
    for (let attempt = 0; attempt < 60; attempt++) {
      const rows = await db.$queryRaw<
        Array<{ count: bigint }>
      >`SELECT COUNT(*) AS count FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%PostTarget%'`;
      if (rows[0].count > BigInt(0)) {
        waiting = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(waiting).toBe(true);
  } finally {
    release();
  }
  await blocker;
  expect(await pending).toBe(false);
  expect(
    (await db.platformPost.findUniqueOrThrow({ where: { id: row.id } }))
      .scheduledPostTargetId,
  ).toBeNull();
});
