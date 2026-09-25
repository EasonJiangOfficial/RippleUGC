import { afterAll, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { makeTestPrisma } from "./db";

vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./db")).makeTestPrisma() }));

import { prisma as cleanupDb } from "@/lib/prisma";
import { cancelAbandonedShell, claimAbandonedShellInTransaction } from "@/scripts/cleanup-abandoned-shells";
import { lockAssetPresignPost } from "@/lib/editing/lock-asset-presign-post";

const writerDb = makeTestPrisma();
const observerDb = makeTestPrisma();
const prefix = `shell-asset-race-${process.pid}-${Date.now()}`;
const userId = `${prefix}-user`;
const now = Date.now();
const age = 7 * 24 * 60 * 60 * 1000;

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

async function waitForBlockedBy(pid: number): Promise<boolean> {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    const waiting = await observerDb.$queryRaw<Array<{ waiting: boolean }>>`
      SELECT TRUE AS waiting FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'
        AND ${pid} = ANY(pg_blocking_pids(pid)) LIMIT 1
    `;
    if (waiting.length > 0) return true;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return false;
}

async function createEmptyPost(id: string) {
  return observerDb.scheduledPost.create({ data: {
    id, userId, description: "Empty planner shell",
    scheduledAt: new Date(now - 14 * 24 * 60 * 60 * 1000),
  } });
}

async function insertAsset(tx: Prisma.TransactionClient, postId: string) {
  await tx.postEditAsset.create({ data: {
    id: `${postId}-asset`, scheduledPostId: postId, kind: "VIDEO",
    storagePath: `${userId}/edit-assets/${postId}.mp4`, filename: "clip.mp4",
    contentType: "video/mp4", sizeBytes: 1,
  } });
}

afterAll(async () => {
  await observerDb.scheduledPost.deleteMany({ where: { userId } });
  await observerDb.user.deleteMany({ where: { id: userId } });
  await Promise.all([cleanupDb.$disconnect(), writerDb.$disconnect(), observerDb.$disconnect()]);
});

it("keeps an asset committed before cleanup gets the post lock", async () => {
  await observerDb.user.create({ data: { id: userId, email: `${userId}@ripple.test`, role: "CREATOR" } });
  const postId = `${prefix}-asset-first`;
  const post = await createEmptyPost(postId);
  const gate = deferred();
  const locked = deferred();
  let writerPid = 0;
  const writer = writerDb.$transaction(async (tx) => {
    const [backend] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
    writerPid = backend.pid;
    expect(await lockAssetPresignPost(tx, postId, userId)).toBe("READY");
    await insertAsset(tx, postId);
    locked.release();
    await gate.promise;
  }, { maxWait: 5_000, timeout: 10_000 });
  await locked.promise;
  const cleanup = cancelAbandonedShell(post, now, age);
  let blocked = false;
  try { blocked = await waitForBlockedBy(writerPid); }
  finally { gate.release(); await writer; }
  expect(blocked).toBe(true);
  expect(await cleanup).toBe(false);
  expect(await observerDb.postEditAsset.count({ where: { scheduledPostId: postId } })).toBe(1);
  expect((await observerDb.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).status).toBe("SCHEDULED");
});

it("refuses an upload that reaches the post after cleanup claims it", async () => {
  const postId = `${prefix}-cleanup-first`;
  await createEmptyPost(postId);
  const gate = deferred();
  const claimed = deferred();
  let cleanupPid = 0;
  const cleanup = cleanupDb.$transaction(async (tx) => {
    const [backend] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
    cleanupPid = backend.pid;
    expect(await claimAbandonedShellInTransaction(tx, postId, now, age)).toBe(1);
    claimed.release();
    await gate.promise;
  }, { maxWait: 5_000, timeout: 10_000 });
  await claimed.promise;
  const writer = writerDb.$transaction(async (tx) => {
    const state = await lockAssetPresignPost(tx, postId, userId);
    if (state === "READY") await insertAsset(tx, postId);
    return state;
  }, { maxWait: 5_000, timeout: 10_000 });
  let blocked = false;
  try { blocked = await waitForBlockedBy(cleanupPid); }
  finally { gate.release(); await cleanup; }
  expect(blocked).toBe(true);
  expect(await writer).toBe("CANCELLED");
  expect(await observerDb.postEditAsset.count({ where: { scheduledPostId: postId } })).toBe(0);
  expect((await observerDb.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).status).toBe("CANCELLED");
});
