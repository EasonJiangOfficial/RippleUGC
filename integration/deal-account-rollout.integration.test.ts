import { afterAll, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { makeTestPrisma } from "./db";
const db = makeTestPrisma();
afterAll(() => db.$disconnect());
it("phase1 preserves old native upserts, backfills provenance and refuses a second folder until phase2", async () => {
  await db.$transaction(async tx => {
    // Transaction-local tables shadow public tables; no shared fixture/schema changes.
    await tx.$executeRawUnsafe('CREATE TEMP TABLE "DriveWatchFolder" (id TEXT PRIMARY KEY, "campaignId" TEXT NOT NULL, "userId" TEXT NOT NULL, "folderId" TEXT NOT NULL) ON COMMIT DROP');
    await tx.$executeRawUnsafe('CREATE UNIQUE INDEX "DriveWatchFolder_campaignId_key" ON "DriveWatchFolder" ("campaignId")');
    await tx.$executeRawUnsafe('CREATE TEMP TABLE "ScheduledPost" (id TEXT PRIMARY KEY, "campaignId" TEXT, "userId" TEXT) ON COMMIT DROP');
    await tx.$executeRawUnsafe(`INSERT INTO "DriveWatchFolder" VALUES ('first','deal','owner','drive-first')`);
    await tx.$executeRawUnsafe(`INSERT INTO "ScheduledPost" VALUES ('queued','deal','owner'),('foreign','deal','stranger')`);
    const migration = readFileSync(new URL("../prisma/migrations/20261022180000_deal_account_sets/migration.sql", import.meta.url), "utf8");
    for (const statement of migration.split(";").filter(s => s.trim())) await tx.$executeRawUnsafe(statement);
    const indexes = await tx.$queryRawUnsafe<{ indexname: string }[]>(`SELECT indexname FROM pg_indexes WHERE schemaname LIKE 'pg_temp_%' AND tablename='DriveWatchFolder'`);
    expect(indexes.map(i => i.indexname)).toEqual(expect.arrayContaining(["DriveWatchFolder_campaignId_key", "DriveWatchFolder_campaignId_idx", "DriveWatchFolder_campaignId_folderId_key"]));
    expect(await tx.$queryRawUnsafe(`SELECT id, "driveWatchFolderId" FROM "ScheduledPost" ORDER BY id`)).toEqual([{ id: "foreign", driveWatchFolderId: null }, { id: "queued", driveWatchFolderId: "first" }]);
    // SQL shape used by an old Prisma native upsert still has its arbiter index.
    await tx.$executeRawUnsafe(`INSERT INTO "DriveWatchFolder" VALUES ('old-client','deal','owner','rotated') ON CONFLICT ("campaignId") DO UPDATE SET "folderId"=EXCLUDED."folderId"`);
    await tx.$executeRawUnsafe('SAVEPOINT second_folder');
    await expect(tx.$executeRawUnsafe(`INSERT INTO "DriveWatchFolder" VALUES ('second','deal','owner','drive-second')`)).rejects.toMatchObject({ code: "P2010", meta: { code: "23505" } });
    await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT second_folder');
    expect(await tx.$queryRawUnsafe('SELECT id, "folderId" FROM "DriveWatchFolder"')).toEqual([{ id: "first", folderId: "rotated" }]);
    // Exact separately reviewed phase2 SQL unlocks the eventual model.
    const enabling = readFileSync(new URL("../prisma/migrations/20261023180000_enable_deal_account_sets/migration.sql", import.meta.url), "utf8");
    await tx.$executeRawUnsafe(enabling);
    await tx.$executeRawUnsafe(`INSERT INTO "DriveWatchFolder" VALUES ('second','deal','owner','drive-second')`);
    expect(await tx.$queryRawUnsafe('SELECT count(*)::int AS count FROM "DriveWatchFolder"')).toEqual([{ count: 2 }]);
  });
});
