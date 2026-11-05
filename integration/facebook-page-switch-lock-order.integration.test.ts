/**
 * A student's Facebook Page switch and a Drive import on the SAME deal queue;
 * they never deadlock (40P01). Real Postgres, two connections.
 *
 * The Drive import locks the deal, then the folder (lib/swello/drive-settings.ts
 * lockDriveFolderInTx), then the folder's posting accounts
 * (lockDriveImportSettingsInTx). The switch
 * (POST /api/campaigns/[id]/accounts { replace: true }) used to lock the Pages
 * first and UPDATE the folder after them: the switch held the Page and waited
 * on the folder, the import held the folder and waited on the Page.
 *
 * The interleave, forced:
 *   1. the import locks the deal and the folder (the REAL lockDriveFolderInTx);
 *   2. the switch starts and blocks on a lock (pg_stat_activity says so);
 *   3. the import locks the folder's posting Page (its own second step);
 *   4. the import commits; the switch lands.
 * With the import's order the switch holds nothing when it blocks (it waits on
 * the deal), so step 3 does not wait. With Pages-first, step 3 deadlocks.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const session = vi.hoisted(() => ({ userId: "" }));
vi.mock("@/lib/session", () => ({ requireSession: async () => ({ userId: session.userId, error: null }) }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: async () => null }));
// Side effects after the commit: not what this file proves.
vi.mock("@/lib/matching/trigger", () => ({ triggerMatchIfCampaignCrossPlatform: async () => {} }));
vi.mock("@/lib/brand-inspiration", () => ({
  reconcileBrandInspiration: async () => ({ ok: true }),
  reconcileGroupInspiration: async () => ({ ok: true }),
  syncBrandInspirationForCreator: async () => ({ ok: true }),
  syncGroupInspirationForCreator: async () => ({ ok: true }),
}));

import { makeTestPrisma } from "./db";
import { prisma } from "@/lib/prisma";
import { POST } from "@/app/api/campaigns/[id]/accounts/route";
import { lockDriveFolderInTx } from "@/lib/swello/drive-settings";

const db = makeTestPrisma();
const importer = makeTestPrisma();
const prefix = `fbsw-lock-${process.pid}-${Date.now()}`;
const userId = `${prefix}-user`;
const dealId = `${prefix}-deal`;
let holderId: string;
let pickId: string;
let folderId: string;

beforeAll(async () => {
  session.userId = userId;
  await db.user.create({ data: { id: userId, email: `${userId}@ripple.test`, role: "CREATOR" } });
  await db.campaign.create({ data: { id: dealId, userId, name: `${prefix} Silqe` } });
  const page = (key: string, campaignId: string | null) =>
    db.connectedAccount.create({
      data: {
        userId,
        campaignId,
        platform: "FACEBOOK",
        platformUserId: `${prefix}-${key}`,
        username: `${prefix}-${key}`,
        accessToken: "encrypted-qa-fixture",
        provider: "POST_FOR_ME",
      },
    });
  holderId = (await page("holder", dealId)).id;
  pickId = (await page("pick", null)).id;
  folderId = (
    await db.driveWatchFolder.create({
      data: { userId, campaignId: dealId, folderId: `${prefix}-f`, folderName: "drafts", postToAccountIds: [holderId], isActive: true },
    })
  ).id;
});

afterAll(async () => {
  await db.driveWatchFolder.deleteMany({ where: { userId } });
  await db.connectedAccount.deleteMany({ where: { userId } });
  await db.campaign.deleteMany({ where: { userId } });
  await db.user.deleteMany({ where: { id: userId } });
  await Promise.all([db.$disconnect(), importer.$disconnect()]);
});

/** Waits until some backend in this database is blocked on a row lock. */
async function untilSomeoneWaitsOnALock() {
  for (let i = 0; i < 200; i++) {
    const [{ n }] = await db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if (n > 0) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("the switch never blocked on the import's locks");
}

it("a Facebook Page switch and a Drive import on the same deal queue: no deadlock, no retry, both land", async () => {
  const transactions = vi.spyOn(prisma, "$transaction");
  const folder = await db.driveWatchFolder.findUniqueOrThrow({ where: { id: folderId } });
  let response: Promise<Response> | null = null;

  await importer.$transaction(
    async (tx) => {
      // 1. The import holds the deal and the folder (the real Drive lock).
      await lockDriveFolderInTx(tx, { userId, campaignId: dealId, existing: folder });
      // 2. The student switches the deal's Page, and blocks.
      response = POST(
        new NextRequest(`http://test/api/campaigns/${dealId}/accounts`, {
          method: "POST",
          body: JSON.stringify({ accountId: pickId, replace: true }),
        }),
        { params: Promise.resolve({ id: dealId }) },
      );
      await untilSomeoneWaitsOnALock();
      // 3. The import's second step: the folder's posting accounts, FOR UPDATE.
      await tx.$queryRaw`SELECT id FROM "ConnectedAccount" WHERE id = ${holderId} FOR UPDATE`;
    },
    { timeout: 20_000, maxWait: 20_000 },
  );

  // 4. The import committed without an abort; the switch lands, first time.
  const res = await response!;
  expect(res.status).toBe(200);
  expect(transactions).toHaveBeenCalledTimes(1);
  const [pick, holder, after] = await Promise.all([
    db.connectedAccount.findUniqueOrThrow({ where: { id: pickId }, select: { campaignId: true } }),
    db.connectedAccount.findUniqueOrThrow({ where: { id: holderId }, select: { campaignId: true, disconnectedAt: true } }),
    db.driveWatchFolder.findUniqueOrThrow({ where: { id: folderId }, select: { postToAccountIds: true } }),
  ]);
  expect(pick.campaignId).toBe(dealId);
  expect(holder).toEqual({ campaignId: null, disconnectedAt: null });
  // The deal's Drive folder now posts to the picked Page.
  expect(after.postToAccountIds).toEqual([pickId]);
  transactions.mockRestore();
});
