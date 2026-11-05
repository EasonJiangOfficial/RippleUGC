/**
 * A coach's account bind and a Drive import on the SAME deal queue; they never
 * deadlock (40P01). Real Postgres, two connections.
 *
 * The codebase's one lock convention is Campaign BEFORE ConnectedAccount: the
 * Drive import takes the deal row FOR UPDATE (lib/swello/drive-settings.ts
 * lockDriveFolderInTx), then its postToAccountIds accounts FOR UPDATE
 * (lockDriveImportSettingsInTx). A coach bind that locked the account first
 * and the deal second deadlocked against it: the bind held the account and
 * waited on the deal, the import held the deal and waited on the account.
 *
 * The interleave, forced:
 *   1. the import locks the deal (the REAL lockDriveFolderInTx);
 *   2. the coach bind starts and blocks on a lock (pg_stat_activity says so);
 *   3. the import locks the account (the import's own second step);
 *   4. the import commits; the bind lands.
 * With Campaign-first the bind holds nothing when it blocks, so step 3 does
 * not wait and nothing aborts. With account-first, step 3 deadlocks: Postgres
 * aborts one side, and either the import throws or the bind needs its retry.
 * Both are refused below.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";

vi.mock("@/lib/matching/trigger", () => ({ triggerMatchIfCampaignCrossPlatform: vi.fn(async () => undefined) }));
vi.mock("@/lib/accounts/account-move-inspiration", () => ({ syncInspirationAfterAccountMove: vi.fn(async () => []) }));

import { makeTestPrisma } from "./db";
import { prisma } from "@/lib/prisma";
import { assignStudentAccount } from "@/lib/org/member-account-edit";
import { lockDriveFolderInTx } from "@/lib/swello/drive-settings";

const db = makeTestPrisma();
const importer = makeTestPrisma();
const prefix = `coach-lock-${process.pid}-${Date.now()}`;
const orgId = `${prefix}-community`;
const coachId = `${prefix}-coach`;
const creatorId = `${prefix}-student`;
const dealId = `${prefix}-deal`;
let accountId: string;

beforeAll(async () => {
  await db.user.create({ data: { id: orgId, email: `${orgId}@ripple.test`, role: "BRAND", orgType: "COMMUNITY" } });
  await db.user.create({ data: { id: creatorId, email: `${creatorId}@ripple.test`, role: "CREATOR" } });
  await db.brandMembership.create({ data: { brandId: orgId, creatorId } });
  await db.campaign.create({ data: { id: dealId, userId: creatorId, name: `${prefix} Spring Push` } });
  const account = await db.connectedAccount.create({
    data: {
      userId: creatorId,
      platform: "INSTAGRAM",
      platformUserId: `${prefix}-ig`,
      username: "maya.chen",
      accessToken: "encrypted-qa-fixture",
      provider: "POST_FOR_ME",
    },
  });
  accountId = account.id;
});

afterAll(async () => {
  await db.connectedAccount.deleteMany({ where: { userId: creatorId } });
  await db.campaign.deleteMany({ where: { userId: creatorId } });
  await db.brandMembership.deleteMany({ where: { brandId: orgId } });
  await db.user.deleteMany({ where: { id: { in: [orgId, creatorId] } } });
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
  throw new Error("the coach bind never blocked on the import's deal lock");
}

it("a coach bind and a Drive import on the same deal queue: no deadlock, no retry, both land", async () => {
  const transactions = vi.spyOn(prisma, "$transaction");
  let bind: Promise<Awaited<ReturnType<typeof assignStudentAccount>>> | null = null;

  await importer.$transaction(
    async (tx) => {
      // 1. The import holds the deal (the real Drive lock: the creator's User
      //    row, then the Campaign row, FOR UPDATE).
      await lockDriveFolderInTx(tx, { userId: creatorId, campaignId: dealId, existing: null });
      // 2. The coach links the account onto that deal, and blocks.
      bind = assignStudentAccount({
        gate: { orgId, orgKind: "COMMUNITY", userId: coachId },
        creatorId,
        accountId,
        body: { campaignId: dealId },
      });
      await untilSomeoneWaitsOnALock();
      // 3. The import's second step: the deal's posting accounts, FOR UPDATE.
      await tx.$queryRaw`SELECT id FROM "ConnectedAccount" WHERE id = ${accountId} FOR UPDATE`;
    },
    { timeout: 20_000, maxWait: 20_000 },
  );

  // 4. The import committed without an abort; the bind lands, first time.
  const result = await bind!;
  expect(result).toMatchObject({ kind: "ok", account: { id: accountId, campaignId: dealId } });
  expect(transactions).toHaveBeenCalledTimes(1);
  const row = await db.connectedAccount.findUniqueOrThrow({ where: { id: accountId }, select: { campaignId: true } });
  expect(row.campaignId).toBe(dealId);
  transactions.mockRestore();
});
