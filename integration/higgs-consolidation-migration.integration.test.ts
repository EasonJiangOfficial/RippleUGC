import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execFile } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { PrismaClient, type PostStatus } from "@prisma/client";
import { resolveTestDatabaseUrl } from "./db";
import {
  DEST, DEST_ACCOUNTS, DEST_FOLDER, DEST_PAY, DEST_POSTS, DEST_TARGETS, MASTER, MIGRATION, OWNER,
  SOURCE, SOURCE_ACCOUNTS, SOURCE_FOLDER, SOURCE_PAY, SOURCE_POSTS, SOURCE_TARGETS,
} from "../scripts/verify-higgs-consolidation";

/**
 * prisma/migrations/20261029100000_higgs_consolidation, run for real by `prisma migrate
 * deploy` (the command Vercel and all three Railway releases run) on disposable databases.
 *
 * One template database is migrated from EMPTY to the step before this migration. Each case
 * clones it, seeds the production shapes of the 2026-10-29 read-only capture (2 deals,
 * 6 accounts, 2 folders, 56 posts, 78 targets, 88 pay rows), changes or breaks one thing,
 * deploys, and runs scripts/verify-higgs-consolidation.ts. Deploy must exit 0 every time: a
 * clean fixture MOVES, normal growth since the capture still MOVES, every broken one SKIPS with
 * nothing written, a held lock on anything a guard reads SKIPS, and a re-run is a no-op.
 *
 * Prisma does not print the migration's WARNING, so each case first runs the same SQL with
 * its RAISE WARNING/NOTICE turned into RAISE EXCEPTION inside a transaction that rolls back:
 * the error text names the exact guard that fired. The shipped file is what deploy runs.
 *
 * ⚠️ SAFETY: every database this file touches is minted here, on the loopback server the
 * suite's own rail accepted, named ripplev2_qa_higgsmig_*_test, and dropped afterwards.
 */

const run = promisify(execFile);
const REPO_ROOT = join(__dirname, "..");
const SQL = readFileSync(join(REPO_ROOT, "prisma/migrations", MIGRATION, "migration.sql"), "utf8");
const MINTED = new Set<string>();
const dbName = (tag: string) => `ripplev2_qa_higgsmig_${tag}_test`;

function urlFor(name: string): string {
  const u = new URL(resolveTestDatabaseUrl()); // loopback + "test" rail, reused for host/port/creds only
  if (!["localhost", "127.0.0.1", "::1"].includes(u.hostname) || !/^ripplev2_qa_higgsmig_[a-z0-9_]+_test$/.test(name)) {
    throw new Error(`[higgs] refusing database ${name} on ${u.hostname}`);
  }
  u.pathname = `/${name}`;
  u.search = "?schema=public";
  return u.toString();
}

const admin = new PrismaClient({ datasources: { db: { url: resolveTestDatabaseUrl() } }, log: ["error"] });

async function createDb(name: string, template?: string): Promise<string> {
  const url = urlFor(name);
  MINTED.add(name);
  await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.$executeRawUnsafe(`CREATE DATABASE "${name}"${template ? ` TEMPLATE "${template}"` : ""}`);
  return url;
}

/** A Prisma project whose migrations folder holds every branch migration, with or without this one. */
function makeProject(withThis: boolean): string {
  const root = mkdtempSync(join(tmpdir(), "higgs-mig-"));
  const src = join(REPO_ROOT, "prisma", "migrations");
  mkdirSync(join(root, "migrations"));
  cpSync(join(REPO_ROOT, "prisma", "schema.prisma"), join(root, "schema.prisma"));
  cpSync(join(src, "migration_lock.toml"), join(root, "migrations", "migration_lock.toml"));
  for (const name of readdirSync(src)) {
    if (!statSync(join(src, name)).isDirectory() || (!withThis && name === MIGRATION)) continue;
    cpSync(join(src, name), join(root, "migrations", name), { recursive: true });
  }
  return root;
}

async function sh(cmd: string, args: string[], url: string): Promise<{ code: number; stdout: string; out: string }> {
  try {
    const r = await run(cmd, args, { cwd: REPO_ROOT, env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, maxBuffer: 32 << 20 });
    return { code: 0, stdout: r.stdout, out: r.stdout + r.stderr };
  } catch (e) {
    const err = e as { code?: number; stdout?: string; stderr?: string };
    return { code: typeof err.code === "number" ? err.code : 1, stdout: err.stdout ?? "", out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
}

let before: string;
let full: string;
const deploy = (project: string, url: string) => sh("npx", ["prisma", "migrate", "deploy", "--schema", join(project, "schema.prisma")], url);

async function verify(url: string): Promise<{ code: number; verdict: string | undefined; report: { failed: string[] } }> {
  const r = await sh("npx", ["tsx", "scripts/verify-higgs-consolidation.ts"], url);
  const verdict = r.stdout.match(/^HIGGS_CONSOLIDATION_VERDICT=(\w+)$/m)?.[1];
  const json = r.stdout.slice(r.stdout.indexOf("{"), r.stdout.lastIndexOf("}") + 1);
  return { code: r.code, verdict, report: verdict ? JSON.parse(json) : { failed: [r.out] } };
}

/**
 * Which guard fires: the shipped SQL with its messages promoted to errors, in a transaction
 * that rolls back. The NOT_HERE and MOVED notices sit inside the guarded block, so promoted
 * they are re-raised through its handler; the LAST code word in the text is the real one.
 */
async function probe(db: PrismaClient): Promise<string> {
  const loud = SQL.replace(/RAISE (WARNING|NOTICE) 'HIGGS_CONSOLIDATION_/g, "RAISE EXCEPTION 'HIGGS_CONSOLIDATION_");
  try {
    await db.$transaction(async (tx) => { await tx.$executeRawUnsafe(loud); }, { timeout: 60_000 });
  } catch (e) {
    const words = [...String((e as Error).message).matchAll(/HIGGS_CONSOLIDATION_(?:MOVED|SKIPPED HIGGS_SKIP_\w+)/g)];
    return words.at(-1)?.[0] ?? String(e);
  }
  return "no message";
}

/** Every row of every table the move can touch, as one string. */
async function snapshot(db: PrismaClient): Promise<string> {
  const [{ s }] = await db.$queryRawUnsafe<{ s: string }[]>(`
    SELECT md5(coalesce(string_agg(t, '|' ORDER BY t), '')) AS s FROM (
      SELECT 'c' || to_jsonb(x)::text t FROM "Campaign" x UNION ALL
      SELECT 'a' || to_jsonb(x)::text FROM "ConnectedAccount" x UNION ALL
      SELECT 'f' || to_jsonb(x)::text FROM "DriveWatchFolder" x UNION ALL
      SELECT 'p' || to_jsonb(x)::text FROM "ScheduledPost" x UNION ALL
      SELECT 't' || to_jsonb(x)::text FROM "PostTarget" x UNION ALL
      SELECT 'pp' || to_jsonb(x)::text FROM "PlatformPost" x UNION ALL
      SELECT 'aac' || to_jsonb(x)::text FROM "AdminAccountConnection" x) s`);
  return s;
}

async function rows(db: PrismaClient, table: string): Promise<Record<string, Record<string, unknown>>> {
  const r = await db.$queryRawUnsafe<{ id: string; j: Record<string, unknown> }[]>(`SELECT id, to_jsonb(x) AS j FROM "${table}" x`);
  return Object.fromEntries(r.map((x) => [x.id, x.j]));
}

const OTHER_USER = "higgs-other-member";
const day = (n: number) => new Date(Date.UTC(2026, 8, 1 + n, 15));

/** The production shapes of the read-only capture (counts, statuses, routes), with the real pinned
 * ids: posts, accounts, folders, and every pinned target and pay row id the guards check. */
async function seed(db: PrismaClient): Promise<void> {
  await db.user.createMany({ data: [
    { id: OWNER, email: "owner@higgs.test" },
    { id: "cmn3jgrxd0000wfow0hkv8m7e", email: "admin@higgs.test" },
    { id: OTHER_USER, email: "member@higgs.test" },
  ] });
  await db.campaign.create({ data: { id: MASTER, userId: "cmn3jgrxd0000wfow0hkv8m7e", name: "Higgsfield", isMaster: true, dailyVideos: 5 } });
  await db.campaign.createMany({ data: [
    { id: SOURCE, userId: OWNER, name: "JAY", dailyVideos: 5 },
    { id: DEST, userId: OWNER, name: "VO", dailyVideos: 5, masterCampaignId: MASTER },
    { id: "higgs-other-member-row", userId: OTHER_USER, name: "Higgsfield", dailyVideos: 5, masterCampaignId: MASTER },
  ] });
  const platforms = ["INSTAGRAM", "TIKTOK", "YOUTUBE"] as const;
  await db.connectedAccount.createMany({ data: [...SOURCE_ACCOUNTS.map((id, i) => [id, SOURCE, i] as const), ...DEST_ACCOUNTS.map((id, i) => [id, DEST, i] as const)]
    .map(([id, campaignId, i]) => ({ id, userId: OWNER, campaignId, platform: platforms[i], platformUserId: id, username: `h${i}`, accessToken: "enc", provider: "POST_FOR_ME", updatedAt: day(0) })) });
  // Routes stored unsorted: the guards compare them sorted.
  await db.driveWatchFolder.createMany({ data: [
    { id: DEST_FOLDER, userId: OWNER, campaignId: DEST, folderId: "drive-vo", folderName: "VO", postToAccountIds: [...DEST_ACCOUNTS].reverse(), createdAt: new Date("2026-06-30T18:06:45.558Z"), updatedAt: day(0) },
    { id: SOURCE_FOLDER, userId: OWNER, campaignId: SOURCE, folderId: "drive-jay", folderName: "JAY", postToAccountIds: [SOURCE_ACCOUNTS[1], SOURCE_ACCOUNTS[2], SOURCE_ACCOUNTS[0]], createdAt: new Date("2026-07-21T01:48:23.984Z"), updatedAt: day(0) },
  ] });
  // The destination's inspiration links (18 on production); the FK sweep must ignore them.
  await db.refreshTarget.createMany({ data: [0, 1].map((i) => ({ id: `higgs-rt-${i}`, kind: "PUBLIC_CREATOR", dedupKey: `higgs-rt-${i}` })) });
  await db.campaignRefreshLink.createMany({ data: [0, 1].map((i) => ({ campaignId: DEST, targetId: `higgs-rt-${i}` })) });
  // Source 26: 4 PUBLISHED, 7 PARTIALLY_PUBLISHED, 15 SCHEDULED shells. Dest 30: 15 PUBLISHED, 15 SCHEDULED shells.
  const srcStatus = (i: number): PostStatus => (i < 4 ? "PUBLISHED" : i < 11 ? "PARTIALLY_PUBLISHED" : "SCHEDULED");
  const dstStatus = (i: number): PostStatus => (i < 15 ? "PUBLISHED" : "SCHEDULED");
  await db.scheduledPost.createMany({ data: [
    ...SOURCE_POSTS.map((id, i) => ({ id, userId: OWNER, campaignId: SOURCE, driveWatchFolderId: SOURCE_FOLDER, status: srcStatus(i), publishJobId: i < 11 ? `job-${id}` : null })),
    ...DEST_POSTS.map((id, i) => ({ id, userId: OWNER, campaignId: DEST, driveWatchFolderId: DEST_FOLDER, status: dstStatus(i), publishJobId: i < 15 ? `job-${id}` : null })),
  ].map((p, n) => ({ ...p, description: "", scheduledAt: day(n % 20), updatedAt: day(1) })) });
  // 33 + 45 targets, on the pinned target ids. A PARTIALLY_PUBLISHED post failed 8 of its 21 sends.
  const targets: { id: string; scheduledPostId: string; connectedAccountId: string; status: "PUBLISHED" | "FAILED" }[] = [];
  let failed = 0;
  SOURCE_POSTS.slice(0, 11).forEach((post, i) => SOURCE_ACCOUNTS.forEach((acc) =>
    targets.push({ id: SOURCE_TARGETS[targets.length], scheduledPostId: post, connectedAccountId: acc, status: i >= 4 && failed < 8 && ++failed ? "FAILED" : "PUBLISHED" })));
  DEST_POSTS.slice(0, 15).forEach((post) => DEST_ACCOUNTS.forEach((acc) =>
    targets.push({ id: DEST_TARGETS[targets.length - SOURCE_TARGETS.length], scheduledPostId: post, connectedAccountId: acc, status: "PUBLISHED" })));
  await db.postTarget.createMany({ data: targets.map((t) => ({ ...t, updatedAt: day(2) })) });
  // 31 + 57 PlatformPost (pay) rows on the pinned pay ids; 18 + 45 linked to a published target.
  const linkable = (accounts: string[]) => targets.filter((t) => t.status === "PUBLISHED" && accounts.includes(t.connectedAccountId));
  const pay = (accounts: string[], ids: string[], linked: number) => ids.map((id, i) => {
    const target = i < linked ? linkable(accounts)[i] : undefined;
    const account = target?.connectedAccountId ?? accounts[i % 3];
    return {
      id, connectedAccountId: account, platformPostId: `native-${accounts[0]}-${i}`,
      platform: platforms[accounts.indexOf(account)], postedAt: day(i % 20), scheduledPostTargetId: target?.id ?? null,
    };
  });
  await db.platformPost.createMany({ data: [...pay(SOURCE_ACCOUNTS, SOURCE_PAY, 18), ...pay(DEST_ACCOUNTS, DEST_PAY, 45)] });
  // Sanity: the shapes the migration pins.
  const [c] = await db.$queryRawUnsafe<{ t: number; pp: number }[]>(`SELECT (SELECT count(*) FROM "PostTarget")::int AS t, (SELECT count(*) FROM "PlatformPost")::int AS pp`);
  expect(c).toEqual({ t: 78, pp: 88 });
}

type Case = { tag: string; mutate?: (db: PrismaClient) => Promise<void> };

async function fixture(tag: string, mutate?: Case["mutate"]): Promise<{ url: string; db: PrismaClient }> {
  const url = await createDb(dbName(tag), dbName("tpl"));
  const db = new PrismaClient({ datasources: { db: { url } }, log: ["error"] });
  await seed(db);
  await mutate?.(db);
  return { url, db };
}

const ledger = async (db: PrismaClient) =>
  db.$queryRawUnsafe<{ finished: boolean; rolled: boolean }[]>(
    `SELECT finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS rolled FROM _prisma_migrations WHERE migration_name = $1`, MIGRATION);

const open: PrismaClient[] = [];
beforeAll(async () => {
  before = makeProject(false);
  full = makeProject(true);
  const url = await createDb(dbName("tpl"));
  const r = await deploy(before, url);
  expect(r.code, r.out).toBe(0);
  expect(r.out).not.toContain(MIGRATION);
}, 900_000);

afterAll(async () => {
  await Promise.all(open.map((d) => d.$disconnect()));
  for (const name of MINTED) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.$disconnect();
  for (const p of [before, full]) if (p) rmSync(p, { recursive: true, force: true });
}, 120_000);

describe("20261029100000_higgs_consolidation under prisma migrate deploy", () => {
  it("an empty database (every non-production one) applies it as a no-op", async () => {
    const url = await createDb(dbName("empty"), dbName("tpl"));
    const db = new PrismaClient({ datasources: { db: { url } }, log: ["error"] });
    open.push(db);
    expect(await probe(db)).toBe("HIGGS_CONSOLIDATION_SKIPPED HIGGS_SKIP_NOT_HERE");
    const r = await deploy(full, url);
    expect(r.code, r.out).toBe(0);
    expect(await ledger(db)).toEqual([{ finished: true, rolled: false }]);
  }, 120_000);

  it("the production-shaped fixture MOVES exactly, and a re-run is a no-op", async () => {
    const { url, db } = await fixture("clean");
    open.push(db);
    const pre = { posts: await rows(db, "ScheduledPost"), accounts: await rows(db, "ConnectedAccount"), folders: await rows(db, "DriveWatchFolder"), campaigns: await rows(db, "Campaign") };
    const preTargets = await rows(db, "PostTarget");
    const prePay = await rows(db, "PlatformPost");
    expect((await verify(url)).verdict).toBe("SKIPPED");
    expect(await probe(db)).toBe("HIGGS_CONSOLIDATION_MOVED");

    const startedAt = Date.now();
    const r = await deploy(full, url);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(MIGRATION);
    expect(await ledger(db)).toEqual([{ finished: true, rolled: false }]);
    const v = await verify(url);
    expect(v.verdict, JSON.stringify(v.report.failed)).toBe("MOVED");
    expect(v.code).toBe(0);

    const posts = await rows(db, "ScheduledPost");
    for (const id of [...SOURCE_POSTS, ...DEST_POSTS]) {
      expect(posts[id].campaignId).toBe(DEST);
      // Byte-identical except campaignId, updatedAt included.
      expect({ ...posts[id], campaignId: null }).toEqual({ ...pre.posts[id], campaignId: null });
    }
    const accounts = await rows(db, "ConnectedAccount");
    for (const id of [...SOURCE_ACCOUNTS, ...DEST_ACCOUNTS]) {
      expect(accounts[id].campaignId).toBe(DEST);
      expect({ ...accounts[id], campaignId: null, updatedAt: null }).toEqual({ ...pre.accounts[id], campaignId: null, updatedAt: null });
    }
    // Writer semantics: Prisma's updateMany bumps the moved rows only.
    for (const id of SOURCE_ACCOUNTS) expect(accounts[id].updatedAt).not.toEqual(pre.accounts[id].updatedAt);
    for (const id of DEST_ACCOUNTS) expect(accounts[id].updatedAt).toEqual(pre.accounts[id].updatedAt);
    const folders = await rows(db, "DriveWatchFolder");
    expect(folders[SOURCE_FOLDER].campaignId).toBe(DEST);
    expect(folders[SOURCE_FOLDER].updatedAt).not.toEqual(pre.folders[SOURCE_FOLDER].updatedAt);
    expect(folders[DEST_FOLDER]).toEqual(pre.folders[DEST_FOLDER]);
    expect({ ...folders[SOURCE_FOLDER], campaignId: null, updatedAt: null }).toEqual({ ...pre.folders[SOURCE_FOLDER], campaignId: null, updatedAt: null });
    expect(await rows(db, "PostTarget")).toEqual(preTargets);
    expect(await rows(db, "PlatformPost")).toEqual(prePay);
    const campaigns = await rows(db, "Campaign");
    expect(campaigns[DEST]).toEqual(pre.campaigns[DEST]);
    expect(campaigns[MASTER]).toEqual(pre.campaigns[MASTER]);
    expect(campaigns[SOURCE].archiveReason).toBe("MANUAL");
    // Stored as UTC wall time, like every Prisma DateTime.
    const archivedAt = Date.parse(`${campaigns[SOURCE].archivedAt as string}Z`);
    expect(Math.abs(archivedAt - startedAt)).toBeLessThan(5 * 60_000);
    expect({ ...campaigns[SOURCE], archivedAt: null, archiveReason: null, updatedAt: null }).toEqual({ ...pre.campaigns[SOURCE], updatedAt: null });

    // Re-run (as a re-applied copy would): skips on the archived source, writes nothing.
    const after = await snapshot(db);
    expect(await probe(db)).toBe("HIGGS_CONSOLIDATION_SKIPPED HIGGS_SKIP_ALREADY_ARCHIVED");
    await db.$executeRawUnsafe(`DELETE FROM _prisma_migrations WHERE migration_name = $1`, MIGRATION);
    const again = await deploy(full, url);
    expect(again.code, again.out).toBe(0);
    expect(await snapshot(db)).toBe(after);
    expect((await verify(url)).verdict).toBe("MOVED");
  }, 180_000);

  it("backfills a NULL provenance to the post's own deal folder before the folders merge", async () => {
    const { url, db } = await fixture("nullprov", async (d) => {
      await d.$executeRawUnsafe(`UPDATE "ScheduledPost" SET "driveWatchFolderId" = NULL WHERE id IN ($1, $2)`, SOURCE_POSTS[20], DEST_POSTS[20]);
    });
    open.push(db);
    const r = await deploy(full, url);
    expect(r.code, r.out).toBe(0);
    expect((await verify(url)).verdict).toBe("MOVED");
    const posts = await rows(db, "ScheduledPost");
    expect([posts[SOURCE_POSTS[20]].driveWatchFolderId, posts[DEST_POSTS[20]].driveWatchFolderId]).toEqual([SOURCE_FOLDER, DEST_FOLDER]);
  }, 120_000);

  it("normal growth since the capture still MOVES: new shells, a filled shell, a new pay row, a deleted empty shell", async () => {
    let newSourceShell = "";
    let newDestShell = "";
    const { url, db } = await fixture("growth", async (d) => {
      // The scraper's new native TikTok (one landed between the dry run and the capture).
      await d.platformPost.create({ data: { connectedAccountId: SOURCE_ACCOUNTS[1], platformPostId: "new-tiktok", platform: "TIKTOK", postedAt: new Date() } });
      // ensure-daily shells on both deals (a creator draft row has NULL provenance).
      newDestShell = (await d.scheduledPost.create({ data: { userId: OWNER, campaignId: DEST, driveWatchFolderId: DEST_FOLDER, description: "", scheduledAt: day(30) } })).id;
      newSourceShell = (await d.scheduledPost.create({ data: { userId: OWNER, campaignId: SOURCE, description: "", scheduledAt: day(30) } })).id;
      // A pinned empty shell deleted in the planner, and another one filled by Drive.
      await d.scheduledPost.delete({ where: { id: SOURCE_POSTS[25] } });
      await d.postTarget.create({ data: { scheduledPostId: DEST_POSTS[20], connectedAccountId: DEST_ACCOUNTS[0] } });
    });
    open.push(db);
    expect(await probe(db)).toBe("HIGGS_CONSOLIDATION_MOVED");
    const r = await deploy(full, url);
    expect(r.code, r.out).toBe(0);
    const v = await verify(url);
    expect(v.verdict, JSON.stringify(v.report.failed)).toBe("MOVED");
    expect(v.code).toBe(0);
    const posts = await rows(db, "ScheduledPost");
    expect(posts[SOURCE_POSTS[25]]).toBeUndefined();
    // The new source shell moved with the rest, backfilled to its ORIGINAL deal's folder.
    expect([posts[newSourceShell].campaignId, posts[newSourceShell].driveWatchFolderId]).toEqual([DEST, SOURCE_FOLDER]);
    expect([posts[newDestShell].campaignId, posts[newDestShell].driveWatchFolderId]).toEqual([DEST, DEST_FOLDER]);
    expect(Object.values(posts).filter((p) => p.campaignId === SOURCE)).toEqual([]);
  }, 120_000);

  const broken: Array<Case & { code: string }> = [
    { tag: "publishing", code: "HIGGS_SKIP_G11_POSTS", mutate: (d) => d.$executeRawUnsafe(`UPDATE "ScheduledPost" SET status = 'PUBLISHING' WHERE id = $1`, DEST_POSTS[16]).then(() => undefined) },
    { tag: "target_publishing", code: "HIGGS_SKIP_G13_TARGETS", mutate: (d) => d.$executeRawUnsafe(`UPDATE "PostTarget" SET status = 'PUBLISHING' WHERE "scheduledPostId" = $1 AND status = 'FAILED'`, SOURCE_POSTS[4]).then(() => undefined) },
    // Shrink or move of a pinned row still skips; growth does not (the growth case above).
    { tag: "pay_lost", code: "HIGGS_SKIP_G17_PAY_RECORDS", mutate: (d) => d.platformPost.delete({ where: { id: DEST_PAY[56] } }).then(() => undefined) },
    { tag: "target_lost", code: "HIGGS_SKIP_G13_TARGETS", mutate: (d) => d.postTarget.delete({ where: { id: DEST_TARGETS[0] } }).then(() => undefined) },
    { tag: "pinned_post_deleted", code: "HIGGS_SKIP_G13_TARGETS", mutate: (d) => d.scheduledPost.delete({ where: { id: SOURCE_POSTS[0] } }).then(() => undefined) },
    // ...and growth in the same window cannot hide it (each passed the old count floors).
    { tag: "target_lost_masked", code: "HIGGS_SKIP_G13_TARGETS", mutate: async (d) => {
      await d.postTarget.delete({ where: { id: SOURCE_TARGETS[0] } });
      await d.postTarget.createMany({ data: SOURCE_ACCOUNTS.slice(0, 2).map((acc) => ({ scheduledPostId: SOURCE_POSTS[20], connectedAccountId: acc })) });
    } },
    { tag: "pinned_post_deleted_masked", code: "HIGGS_SKIP_G13_TARGETS", mutate: async (d) => {
      await d.scheduledPost.delete({ where: { id: SOURCE_POSTS[0] } });
      await d.postTarget.createMany({ data: SOURCE_ACCOUNTS.map((acc) => ({ scheduledPostId: SOURCE_POSTS[21], connectedAccountId: acc })) });
    } },
    { tag: "pay_lost_masked", code: "HIGGS_SKIP_G17_PAY_RECORDS", mutate: async (d) => {
      await d.platformPost.delete({ where: { id: DEST_PAY[0] } });
      await d.platformPost.create({ data: { connectedAccountId: DEST_ACCOUNTS[1], platformPostId: "scraped-meanwhile", platform: "TIKTOK", postedAt: new Date() } });
    } },
    { tag: "pinned_post_moved", code: "HIGGS_SKIP_G11_POSTS", mutate: (d) => d.$executeRawUnsafe(`UPDATE "ScheduledPost" SET "campaignId" = NULL WHERE id = $1`, SOURCE_POSTS[20]).then(() => undefined) },
    { tag: "outside_open", code: "HIGGS_SKIP_G14_OUTSIDE_TARGETS", mutate: async (d) => {
      const p = await d.scheduledPost.create({ data: { userId: OWNER, description: "", scheduledAt: day(40), status: "SCHEDULED" } });
      await d.postTarget.create({ data: { scheduledPostId: p.id, connectedAccountId: SOURCE_ACCOUNTS[0] } });
    } },
    { tag: "admin_connection", code: "HIGGS_SKIP_G16_ADMIN_CONNECTION", mutate: (d) => d.adminAccountConnection.create({ data: { connectedAccountId: SOURCE_ACCOUNTS[0], campaignId: SOURCE, creatorUserId: OWNER, connectedByAdminId: "cmn3jgrxd0000wfow0hkv8m7e" } }).then(() => undefined) },
    { tag: "reconnected", code: "HIGGS_SKIP_G9_ACCOUNTS", mutate: (d) => d.connectedAccount.update({ where: { id: DEST_ACCOUNTS[2] }, data: { disconnectedAt: new Date() } }).then(() => undefined) },
    // An error that is NOT a guard, after W1-W3 already wrote: still exit 0, everything rolled back.
    { tag: "unexpected", code: "HIGGS_SKIP_UNEXPECTED", mutate: async (d) => {
      await d.$executeRawUnsafe(`CREATE FUNCTION higgs_boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM 1 / 0; RETURN NEW; END $$`);
      await d.$executeRawUnsafe(`CREATE TRIGGER higgs_boom BEFORE UPDATE ON "DriveWatchFolder" FOR EACH ROW EXECUTE FUNCTION higgs_boom()`);
    } },
  ];

  it.each(broken)("$tag: deploy exits 0, skips with $code, writes nothing", async ({ tag, code, mutate }) => {
    const { url, db } = await fixture(tag, mutate);
    open.push(db);
    const pre = await snapshot(db);
    expect(await probe(db)).toBe(`HIGGS_CONSOLIDATION_SKIPPED ${code}`);
    const r = await deploy(full, url);
    expect(r.code, r.out).toBe(0);
    expect(await ledger(db)).toEqual([{ finished: true, rolled: false }]);
    expect(await snapshot(db)).toBe(pre);
    const v = await verify(url);
    expect(v.verdict, JSON.stringify(v.report)).toBe("SKIPPED");
    expect(v.code).toBe(2);
  }, 120_000);

  it("a held row lock (an import or publish mid-flight) skips after lock_timeout; deploy exits 0", async () => {
    const { url, db } = await fixture("held_lock");
    open.push(db);
    const holder = new PrismaClient({ datasources: { db: { url } }, log: ["error"] });
    open.push(holder);
    const pre = await snapshot(db);
    let release!: () => void;
    const released = new Promise<void>((r) => { release = r; });
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => { locked = r; });
    const holding = holder.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(`SELECT id FROM "Campaign" WHERE id = $1 FOR UPDATE`, SOURCE);
      locked();
      await released;
    }, { timeout: 120_000 });
    await isLocked;
    try {
      expect(await probe(db)).toBe("HIGGS_CONSOLIDATION_SKIPPED HIGGS_SKIP_LOCK_TIMEOUT");
      const started = Date.now();
      const r = await deploy(full, url);
      expect(r.code, r.out).toBe(0);
      expect(Date.now() - started).toBeGreaterThanOrEqual(10_000);
    } finally {
      release();
      await holding;
    }
    expect(await ledger(db)).toEqual([{ finished: true, rolled: false }]);
    expect(await snapshot(db)).toBe(pre);
    expect((await verify(url)).verdict).toBe("SKIPPED");
  }, 180_000);

  // ── G14 / G16 read rows the move does not own. They are LOCKED, not just read: a
  // writer holding one makes the move wait out lock_timeout and skip, where an unlocked
  // read would have moved and let that writer commit a change the guard never saw.

  /** Hold `work` open in its own transaction until the returned release() is called. */
  async function hold(url: string, work: (tx: Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0]) => Promise<unknown>) {
    const holder = new PrismaClient({ datasources: { db: { url } }, log: ["error"] });
    open.push(holder);
    let release!: () => void;
    const released = new Promise<void>((r) => { release = r; });
    let ready!: () => void;
    const isReady = new Promise<void>((r) => { ready = r; });
    const done = holder.$transaction(async (tx) => { await work(tx); ready(); await released; }, { timeout: 120_000 });
    await isReady;
    return { release: async () => { release(); await done; } };
  }

  /** A post on no deal, CANCELLED (so G14 lets it pass), optionally targeting a source account. */
  async function outsidePost(d: PrismaClient, withTarget: boolean): Promise<string> {
    const p = await d.scheduledPost.create({ data: { userId: OWNER, description: "", scheduledAt: day(40), status: "CANCELLED" } });
    if (withTarget) await d.postTarget.create({ data: { scheduledPostId: p.id, connectedAccountId: SOURCE_ACCOUNTS[0], status: "CANCELLED" } });
    return p.id;
  }

  it("G14: a closed post elsewhere on a source account is locked, so it cannot reopen under the guard", async () => {
    let outside = "";
    const { url, db } = await fixture("g14_lock", async (d) => { outside = await outsidePost(d, true); });
    open.push(db);
    expect(await probe(db)).toBe("HIGGS_CONSOLIDATION_MOVED"); // CANCELLED passes G14
    // The writer that would flip it back to SCHEDULED, holding its row.
    const h = await hold(url, (tx) => tx.$queryRawUnsafe(`SELECT id FROM "ScheduledPost" WHERE id = $1 FOR UPDATE`, outside));
    try {
      expect(await probe(db)).toBe("HIGGS_CONSOLIDATION_SKIPPED HIGGS_SKIP_LOCK_TIMEOUT");
    } finally { await h.release(); }
  }, 120_000);

  it("G14: a post that gains a source-account target while the move waits for the account lock skips", async () => {
    let outside = "";
    const { url, db } = await fixture("g14_phantom", async (d) => { outside = await outsidePost(d, false); });
    open.push(db);
    // Uncommitted: KEY SHARE on the source account, so L6 waits for this commit, and L4
    // (which reads committed targets only) did not lock the post.
    const h = await hold(url, (tx) => tx.postTarget.create({ data: { scheduledPostId: outside, connectedAccountId: SOURCE_ACCOUNTS[0], status: "CANCELLED" } }));
    const probing = probe(db);
    try {
      await vi.waitFor(async () => {
        const [w] = await admin.$queryRawUnsafe<{ n: number }[]>(
          // The only lock waiter in this database is the move (the holder is idle in its transaction;
          // pg_stat_activity.query is cut at 1 kB, inside the file's header comment, so no text match).
          `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1 AND wait_event_type = 'Lock'`, dbName("g14_phantom"));
        expect(w.n).toBe(1);
      }, { timeout: 8_000, interval: 50 });
    } finally { await h.release(); }
    expect(await probing).toBe("HIGGS_CONSOLIDATION_SKIPPED HIGGS_SKIP_G14_OUTSIDE_TARGETS");
    expect(await db.postTarget.count({ where: { scheduledPostId: outside } })).toBe(1);
    expect(await db.campaign.findUniqueOrThrow({ where: { id: SOURCE } })).toMatchObject({ archivedAt: null });
  }, 120_000);

  it("G16: an admin connection written while the move runs is blocked (table SHARE lock), so the move skips", async () => {
    const { url, db } = await fixture("g16_lock");
    open.push(db);
    const h = await hold(url, (tx) => tx.adminAccountConnection.create({ data: { connectedAccountId: "unrelated-account", campaignId: "unrelated-deal", creatorUserId: OTHER_USER, connectedByAdminId: "cmn3jgrxd0000wfow0hkv8m7e" } }));
    try {
      expect(await probe(db)).toBe("HIGGS_CONSOLIDATION_SKIPPED HIGGS_SKIP_LOCK_TIMEOUT");
    } finally { await h.release(); }
    expect(await probe(db)).toBe("HIGGS_CONSOLIDATION_MOVED"); // nothing else was in the way
  }, 120_000);
});
