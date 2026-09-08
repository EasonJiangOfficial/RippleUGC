import { afterAll, beforeEach, expect, it, vi } from "vitest";
import type { Job } from "bullmq";
import { makeTestPrisma } from "./db";
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./db")).makeTestPrisma() }));
vi.mock("axios", () => ({ default: { get: vi.fn(() => { throw new Error("Recovery must not refetch provider"); }) }, isAxiosError: () => false }));
import { prisma as appDb } from "@/lib/prisma";
import { postForMeProvider } from "@/lib/providers/post-for-me";
import { accountRecovery } from "@/lib/refresh/account-recovery";
import type { AccountRetryData } from "@/lib/refresh/account-retry";

const db = makeTestPrisma();
const uid = `retry-recovery-${Date.now()}`;
const aid = `${uid}-account`;
const observedAt = new Date(Date.now() - 2 * 86400_000);
const postedAt = new Date(observedAt.getTime() - 14 * 86400_000);
beforeEach(async () => {
  await db.user.upsert({ where: { id: uid }, update: {}, create: { id: uid, email: `${uid}@example.invalid` } });
  await db.connectedAccount.upsert({ where: { id: aid }, update: { platform: "INSTAGRAM", disconnectedAt: null }, create: {
    id: aid, userId: uid, platform: "INSTAGRAM", platformUserId: "native", username: "synthetic", accessToken: "", provider: "POST_FOR_ME", providerAccountId: "provider",
  } });
  await db.platformPost.deleteMany({ where: { connectedAccountId: aid } });
  await db.scheduledPost.deleteMany({ where: { userId: uid } });
  await db.platformPost.create({ data: { id: `${uid}-post`, connectedAccountId: aid, platform: "INSTAGRAM", platformPostId: "post", postedAt, viewCount: 10 } });
});
afterAll(async () => { await db.user.delete({ where: { id: uid } }); await db.$disconnect(); await appDb.$disconnect(); });

function job(): Job<AccountRetryData> {
  return { id: "durable-job", queueQualifiedName: "qa:failed-account-refresh", data: {
    accountId: aid, userId: uid, providerAccountId: "provider", platformUserId: "native", campaignId: null,
    cycle: "test-day", attempt: 1, notBefore: 0, phase: "writing",
    prepared: JSON.stringify({ version: 1, observedAt: observedAt.toISOString(),
      feed: [{ platform: "INSTAGRAM", platform_post_id: "post", posted_at: postedAt.toISOString(), metrics: { views: 100 }, caption: "synthetic" }],
      seenPostIds: ["post"], paySnapshot: { paymentPerVideoSnapshot: "1.25" }, viewFreezeDays: 14, thumbnails: [] }),
  } } as unknown as Job<AccountRetryData>;
}
const checkpoint = async (current: Job<AccountRetryData>, _token: string | undefined, patch: Partial<AccountRetryData>) => { current.data = { ...current.data, ...patch }; };
async function run(current: Job<AccountRetryData>, afterCommit = checkpoint, rollback = false, signal = new AbortController().signal, beforeFinal?: () => Promise<void>) {
  const recovery = accountRecovery(current, signal, "lease", afterCommit);
  if (beforeFinal) {
    const original = recovery.runFinal!;
    recovery.runFinal = async persist => { await beforeFinal(); await original(persist); };
  }
  if (rollback) {
    const original = recovery.runItem;
    recovery.runItem = (index, key, observed, persist) => original(index, key, observed, async (tx, receipt) => {
      await persist(tx, receipt); throw new Error("crash before commit");
    });
  }
  return postForMeProvider.syncPosts((await db.connectedAccount.findUniqueOrThrow({ where: { id: aid } })), { recovery });
}
const snapshots = () => db.postViewSnapshot.count({ where: { platformPost: { connectedAccountId: aid } } });
it("rolls metrics and receipt back together before commit, then recovers", async () => {
  const current = job();
  await expect(run(current, checkpoint, true)).rejects.toThrow("crash before commit");
  expect((await db.platformPost.findUniqueOrThrow({ where: { id: `${uid}-post` } })).viewCount).toBe(10);
  expect(await snapshots()).toBe(0);
  await run(current);
  expect(await snapshots()).toBe(1);
});
it("recovers crash after commit before queue checkpoint without duplicate history", async () => {
  const current = job();
  await expect(run(current, async () => { throw new Error("checkpoint lost"); })).rejects.toThrow("checkpoint lost");
  expect(await snapshots()).toBe(1);
  expect(current.data.nextItem).toBeUndefined();
  await run(current);
  expect(await snapshots()).toBe(1);
  expect(current.data.nextItem).toBe(1);
});
it("serializes concurrent recoverers and keeps the original payout/date window", async () => {
  await Promise.all([run(job()), run(job())]);
  const post = await db.platformPost.findUniqueOrThrow({ where: { id: `${uid}-post` } });
  expect(post.viewCount).toBe(100);
  expect(post.viewsFrozen).toBe(false); // 14 days at observation, 16 days now.
  expect(post.viewsSyncedAt).toEqual(observedAt);
  expect(await snapshots()).toBe(1);
  expect((await db.postViewSnapshot.findFirstOrThrow({ where: { platformPostId: post.id } })).capturedAt).toEqual(observedAt);
});
it("waits for a concurrent newer normal refresh and does not overwrite it", async () => {
  let locked!: () => void; let release!: () => void;
  const ready = new Promise<void>(resolve => { locked = resolve; });
  const hold = new Promise<void>(resolve => { release = resolve; });
  const normal = db.$transaction(async tx => {
    await tx.platformPost.update({ where: { id: `${uid}-post` }, data: { viewCount: 200, viewsSyncedAt: new Date(observedAt.getTime() + 60_000) } });
    locked(); await hold;
  });
  await ready;
  const recovery = run(job());
  await vi.waitFor(async () => {
    const waiting = await db.$queryRaw<Array<{ count: bigint }>>`SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    expect(Number(waiting[0].count)).toBeGreaterThan(0);
  });
  release(); await normal; await recovery;
  expect((await db.platformPost.findUniqueOrThrow({ where: { id: `${uid}-post` } })).viewCount).toBe(200);
  expect(await snapshots()).toBe(0);
});
it("keeps already-outside-window counts frozen on repeated recovery", async () => {
  const current = job(); const prepared = JSON.parse(current.data.prepared!);
  prepared.feed[0].posted_at = new Date(observedAt.getTime() - 16 * 86400_000).toISOString();
  current.data.prepared = JSON.stringify(prepared);
  await expect(run(current, async () => { throw new Error("checkpoint lost"); })).rejects.toThrow("checkpoint lost");
  await run(current);
  const post = await db.platformPost.findUniqueOrThrow({ where: { id: `${uid}-post` } });
  expect(post.viewCount).toBe(10); expect(post.viewsFrozen).toBe(true);
  expect(post.viewsSyncedAt).toBeNull(); expect(await snapshots()).toBe(1);
});
it("does not checkpoint an invalid item as successful", async () => {
  const current = job(); const prepared = JSON.parse(current.data.prepared!);
  prepared.feed[0].platform_post_id = "missing-row"; delete prepared.feed[0].posted_at;
  current.data.prepared = JSON.stringify(prepared);
  await expect(run(current)).rejects.toThrow("trustworthy posting date");
  expect(current.data.nextItem).toBeUndefined(); expect(await snapshots()).toBe(0);
});
it("never reopens a payout window finalized by an intervening normal sync", async () => {
  await db.platformPost.update({ where: { id: `${uid}-post` }, data: { viewCount: 80, viewsFrozen: true } });
  await run(job());
  const post = await db.platformPost.findUniqueOrThrow({ where: { id: `${uid}-post` } });
  expect(post.viewsFrozen).toBe(true); expect(post.viewCount).toBe(80);
  expect(await snapshots()).toBe(0);
});
async function phantom(frozen = false, date = postedAt) {
  const scheduled = await db.scheduledPost.create({ data: { userId: uid, scheduledAt: date, description: "synthetic" } });
  const target = await db.postTarget.create({ data: { scheduledPostId: scheduled.id, connectedAccountId: aid } });
  return db.platformPost.create({ data: {
    id: `${uid}-phantom`, connectedAccountId: aid, platform: "TIKTOK", platformPostId: "v_pub_file_phantom",
    scheduledPostTargetId: target.id, postedAt: date, caption: "synthetic", viewCount: 0, viewsFrozen: frozen,
    paymentPerVideoSnapshot: 0, basePayMinViewsSnapshot: 0,
  } });
}
it("does not promote or replace a frozen phantom using an older prepared observation", async () => {
  await db.platformPost.deleteMany({ where: { connectedAccountId: aid } });
  const source = await phantom(true);
  await run(job());
  expect(await db.platformPost.findUnique({ where: { id: source.id } })).toMatchObject({ viewsFrozen: true, viewCount: 0, platformPostId: "v_pub_file_phantom" });
  expect(await db.platformPost.count({ where: { connectedAccountId: aid } })).toBe(1);
});
it.each(["disconnect", "shutdown", "pay-basis", "frozen", "twin-frozen", "twin-newer", "twin-frozen-at-lock", "twin-newer-at-lock", "unchanged"])("fences the tail merge after %s between metric commit and finalization", async mode => {
  const date = new Date(observedAt.getTime() - 8 * 86400_000);
  await db.connectedAccount.update({ where: { id: aid }, data: { platform: "TIKTOK" } });
  await db.platformPost.update({ where: { id: `${uid}-post` }, data: { platform: "TIKTOK", postedAt: date, caption: "synthetic" } });
  const source = await phantom(false, date);
  const current = job(); const prepared = JSON.parse(current.data.prepared!);
  prepared.feed[0].platform = "TIKTOK"; prepared.feed[0].posted_at = date.toISOString(); prepared.feed[0].metrics = { view_count: 100 };
  current.data.prepared = JSON.stringify(prepared);
  const controller = new AbortController();
  const changeTwin = async () => { await db.platformPost.update({ where: { id: `${uid}-post` }, data: {
    paymentPerVideoSnapshot: 9, viewCount: 200,
    ...(mode.includes("frozen") ? { viewsFrozen: true } : { viewsSyncedAt: new Date(observedAt.getTime() + 60_000) }),
  } }); };
  const pending = run(current, async (...args) => {
    await checkpoint(...args);
    if (mode === "disconnect") await db.connectedAccount.update({ where: { id: aid }, data: { disconnectedAt: new Date() } });
    else if (mode === "shutdown") controller.abort();
    else if (mode === "pay-basis") await db.platformPost.update({ where: { id: source.id }, data: { paymentPerVideoSnapshot: 10 } });
    else if (mode === "frozen") await db.platformPost.update({ where: { id: source.id }, data: { viewsFrozen: true } });
    else if (mode === "twin-frozen" || mode === "twin-newer") await changeTwin();
  }, false, controller.signal, mode.endsWith("at-lock") ? changeTwin : undefined);
  if (mode === "disconnect" || mode === "shutdown") await expect(pending).rejects.toThrow();
  else await pending;
  if (mode === "unchanged") {
    expect(await db.platformPost.findUnique({ where: { id: source.id } })).toBeNull();
    expect((await db.platformPost.findUniqueOrThrow({ where: { id: `${uid}-post` } })).scheduledPostTargetId).toBe(source.scheduledPostTargetId);
    return;
  }
  expect(await db.platformPost.findUnique({ where: { id: source.id } })).not.toBeNull();
  expect((await db.platformPost.findUniqueOrThrow({ where: { id: `${uid}-post` } })).scheduledPostTargetId).toBeNull();
  if (mode.startsWith("twin-")) {
    const twin = await db.platformPost.findUniqueOrThrow({ where: { id: `${uid}-post` } });
    expect(twin.viewCount).toBe(200); expect(twin.paymentPerVideoSnapshot?.toString()).toBe("9");
  }
});
