/**
 * READ-ONLY verifier for prisma/migrations/20261029100000_higgs_consolidation.
 *
 * That migration never fails a deploy: every guard, a held lock and any error make it
 * SKIP with a WARNING that Prisma does not print. So "the migration deployed" does not
 * mean "the data moved". This script is how you know. It runs ONE transaction,
 * `SET TRANSACTION READ ONLY` (asserted), SELECTs only, and prints aggregate counts and
 * booleans - never a name, handle, token or caption.
 *
 *   railway run --service Scheduler-Poster --environment production -- \
 *     sh -c 'exec node_modules/.bin/tsx scripts/verify-higgs-consolidation.ts' < /dev/null
 *
 * Prints `HIGGS_CONSOLIDATION_VERDICT=<MOVED|SKIPPED|PARTIAL>` then a JSON report.
 *   MOVED   (exit 0) every post-condition of the writer spec section 3 holds.
 *   SKIPPED (exit 2) nothing moved: both deals still hold their own accounts, folder and
 *           posts. `ledger` says whether the migration ran ("applied") or not ("absent").
 *   PARTIAL (exit 3) anything else. `failed` names each broken post-condition. Stop and
 *           look: the migration is atomic, so this means a later change, or a bug.
 * Exit 1 = the verifier itself failed.
 *
 * The post checks are on the 56 pinned pre-move ids that still exist, so an EMPTY pinned
 * shell the creator deleted (before or after the move) does not count against it; a pinned
 * post that carried a target and is gone drops the target floor and reads as PARTIAL.
 */
import { createHash } from "node:crypto";
import { PrismaClient } from "@prisma/client";

export const MIGRATION = "20261029100000_higgs_consolidation";
export const SOURCE = "cmqy7kjmz0001ju04ecb9m0oh";
export const DEST = "cmqy72l7k0004la04wcakrcz4";
export const MASTER = "cmr5u1wxi0126l704uncr3a1u";
export const OWNER = "cmq1ik62w0000la04ufylljju";
export const SOURCE_ACCOUNTS = ["cmqzib7dp0001ky04w3sbfuv8", "cmqzih5fq0001km0aignd28oa", "cmqzik6x0001djr040mhhpkwj"];
export const DEST_ACCOUNTS = ["cmqzhfqqy000pkt0b819azrtp", "cmqzhkzwd0001hu0a3wh0351f", "cmqzhn4ak0021hu0afnhscqw0"];
export const SOURCE_FOLDER = "cmrtzvei80001jv04odjcpera";
export const DEST_FOLDER = "cmr0ykoxi0001ky04x58egnrs";
export const SOURCE_POSTS = [
  "cmr0ywors000ojy04a4rnhd79", "cmr1jrxs40001ju0478xx19nm", "cmr9wlzuo0003jz04bvlt7axp", "cmre9v26m0002ld04tmhpusi6",
  "cmreergoc0002l3044p0wtyvb", "cmreergoi0004l404bwj5qskl", "cmrp75a970002l304t6skr190", "cmrrqpzh50001kq0a6cgor6cp",
  "cmrtzl2dj00d7l604u1bf4g1t", "cmrtzxhzs0003qn0o8awe80qe", "cmrtzxj4u000aqn0o4raxb7v1", "cmrtzxkgd000hqn0oo20794hv",
  "cmrtzxloo000oqn0o6ur01qv7", "cmrux8305001hmx0ov7bs8sq9", "cmrux844b001omx0oms5zpc2m", "cmrux8576001vmx0o2ngywfc5",
  "cmrux86dr0022mx0o8u6n5k5a", "cmrux87dz0029mx0odmy1i8un", "cmrux88lm002gmx0oyucgw1v7", "cmrvgikoj00dqnr0oslknnhrv",
  "cmrxibrpw0004jm04u3eqaa7m", "cms6klwqy0001js046x79kjzt", "cms7pppau0001lb04c5d91m8c", "cms95wap60001la04v87m9959",
  "cmsb5j3ap0001l904n63jaiad", "cmsc8jwp30001jx049d9i9ica",
];
export const DEST_POSTS = [
  "cmqzx637o0007lf049cenjjj8", "cmqzxt06a0001jl04jb7leku5", "cmr0ymgmy0abdp511jur0fto6", "cmr0ymihy0abkp511l72u6xdy",
  "cmr1jrxsk0002ju049m2qkn1a", "cmr9wlzu30002jz049on6jitg", "cmre9v2630001ld0442irxqb0", "cmreergnw0001l3046uhgwekc",
  "cmreergo10003l404gkc9mp1k", "cmrp75a8r0001l304ls14usgj", "cmrrqpzi80003kq0auf37trm2", "cmrtzl2ea00d8l604exc823x6",
  "cmru059k2000vqn0ocr4205oh", "cmru05agb0012qn0oswcvne0i", "cmru05biy0019qn0oyvkp6rfr", "cmru05cll001gqn0odd64w4qm",
  "cmrv8as9l0003nr0ouojsn8f6", "cmrv8atre000anr0o67z9jafj", "cmrv8av6l000hnr0omrgkhi71", "cmrv8awmu000onr0o2m0rsmys",
  "cmrv8axze000vnr0o64vlkgih", "cmrv8azb90012nr0ogt0rf8tj", "cmrvgijkc00djnr0og9k76xy2", "cms0wum230002lb04hp6qw3eh",
  "cms4nfvt10002jx0499zvrcmd", "cms6klwrq0002js04rg3qeudv", "cms7pppcp0003lb046ufp1lyw", "cms95wapw0002la046n2zgu00",
  "cmsb5j3bu0003l904jf3nx4wl", "cmsc8jwpr0002jx04bdsog99s",
];
/** The migration's floors (33 + 45 targets, 31 + 57 pay rows). Both only grow afterwards. */
export const MIN_TARGETS = 78;
export const MIN_PAY_RECORDS = 88;
/** sha256(host + path of DATABASE_URL)[0:16] of production, as the writer pins it. */
const PRODUCTION_TARGET = "d9293ed1ceeeb600";

type Place = "source" | "dest" | "other" | "missing";
export type Ledger = "absent" | "applied" | "failed" | "rolled_back";
export type Verdict = "MOVED" | "SKIPPED" | "PARTIAL";

export type HiggsFacts = {
  ledger: Ledger;
  source: {
    exists: boolean; archived: boolean; archiveReason: string | null; masterCampaignIdNull: boolean;
    posts: number; accounts: number; folders: number; otherFkRefs: number; replicas: number;
    adminConnections: number; payRecords: number;
  };
  dest: {
    exists: boolean; active: boolean; inMaster: boolean; ownerActiveMemberRows: number;
    /** Info only: new daily shells grow it after the move. Before it, the migration needs exactly 30. */
    posts: number; accounts: number; folders: number; distinctDriveFolders: number; payRecords: number;
  };
  accounts: { sourcePinnedOnSource: number; sourcePinnedOnDest: number; destPinnedOnDest: number; pinnedLivePostForMe: number };
  folders: { sourceFolder: Place; destFolder: Place; routesIntact: boolean };
  posts: {
    /** Pinned ids that still exist, on any deal. */
    sourcePinnedExisting: number; destPinnedExisting: number;
    sourcePinnedOnSource: number; sourcePinnedOnDest: number; destPinnedOnDest: number;
    sourcePinnedWithSourceFolder: number; destPinnedWithDestFolder: number;
    pinnedTargets: number; pinnedTargetsOffDest: number;
  };
};

/** Pure: facts in, verdict out. Unit-tested in scripts/__tests__. */
export function classify(f: HiggsFacts): { verdict: Verdict; failed: string[] } {
  const S = f.posts.sourcePinnedExisting;
  const D = f.posts.destPinnedExisting;
  const checks: Array<[string, boolean]> = [
    ["ledger: migration row applied", f.ledger === "applied"],
    ["source: exists", f.source.exists],
    ["source: archived MANUAL", f.source.archived && f.source.archiveReason === "MANUAL"],
    ["source: still ungrouped", f.source.masterCampaignIdNull],
    ["source: owns 0 posts", f.source.posts === 0],
    ["source: owns 0 accounts", f.source.accounts === 0],
    ["source: owns 0 folders", f.source.folders === 0],
    ["source: no other FK reference", f.source.otherFkRefs === 0],
    ["source: no replicas", f.source.replicas === 0],
    ["source: no admin connection", f.source.adminConnections === 0],
    ["source: 0 pay records", f.source.payRecords === 0],
    ["dest: exists and active", f.dest.exists && f.dest.active],
    ["dest: in the Higgsfield master", f.dest.inMaster],
    ["dest: owner's only active member row", f.dest.ownerActiveMemberRows === 1],
    ["dest: exactly the 6 pinned accounts", f.dest.accounts === 6 && f.accounts.sourcePinnedOnDest === 3 && f.accounts.destPinnedOnDest === 3],
    ["accounts: all 6 live POST_FOR_ME", f.accounts.pinnedLivePostForMe === 6],
    ["dest: exactly the 2 pinned folders", f.dest.folders === 2 && f.folders.sourceFolder === "dest" && f.folders.destFolder === "dest"],
    ["folders: distinct Drive folders", f.dest.distinctDriveFolders === 2],
    ["folders: routes unchanged", f.folders.routesIntact],
    [`posts: every remaining pinned source post (${S}) on dest`, f.posts.sourcePinnedOnDest === S && f.posts.sourcePinnedOnSource === 0],
    [`posts: every remaining pinned dest post (${D}) on dest`, f.posts.destPinnedOnDest === D],
    ["posts: provenance names the original deal's folder", f.posts.sourcePinnedWithSourceFolder === S && f.posts.destPinnedWithDestFolder === D],
    [`targets: at least ${MIN_TARGETS} on the pinned posts`, f.posts.pinnedTargets >= MIN_TARGETS],
    ["targets: every account on dest", f.posts.pinnedTargetsOffDest === 0],
    [`pay: at least ${MIN_PAY_RECORDS} records on dest`, f.dest.payRecords >= MIN_PAY_RECORDS],
  ];
  const failed = checks.filter(([, ok]) => !ok).map(([name]) => name);
  if (failed.length === 0) return { verdict: "MOVED", failed };
  const untouched =
    f.source.exists && !f.source.archived &&
    f.accounts.sourcePinnedOnSource === 3 && f.accounts.sourcePinnedOnDest === 0 && f.accounts.destPinnedOnDest === 3 &&
    f.folders.sourceFolder === "source" && f.folders.destFolder === "dest" &&
    f.posts.sourcePinnedOnDest === 0;
  return { verdict: untouched ? "SKIPPED" : "PARTIAL", failed };
}

type Tx = Pick<PrismaClient, "$queryRawUnsafe" | "$executeRawUnsafe">;

async function one<T>(tx: Tx, sql: string, ...args: unknown[]): Promise<T> {
  const rows = await tx.$queryRawUnsafe<T[]>(sql, ...args);
  return rows[0];
}

export async function gatherFacts(tx: Tx): Promise<HiggsFacts> {
  const ledgerRows = await tx.$queryRawUnsafe<{ finished: boolean; rolled: boolean }[]>(
    `SELECT finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS rolled
       FROM _prisma_migrations WHERE migration_name = $1`, MIGRATION);
  const ledger: Ledger = ledgerRows.some((r) => r.finished && !r.rolled) ? "applied"
    : ledgerRows.some((r) => !r.finished && !r.rolled) ? "failed"
    : ledgerRows.length ? "rolled_back" : "absent";

  const camp = await tx.$queryRawUnsafe<{ id: string; archived: boolean; reason: string | null; master: string | null }[]>(
    `SELECT id, "archivedAt" IS NOT NULL AS archived, "archiveReason" AS reason, "masterCampaignId" AS master
       FROM "Campaign" WHERE id IN ($1, $2)`, SOURCE, DEST);
  const src = camp.find((c) => c.id === SOURCE);
  const dst = camp.find((c) => c.id === DEST);

  const counts = await one<Record<string, number>>(tx, `
    SELECT
      (SELECT count(*) FROM "ScheduledPost" WHERE "campaignId" = $1)::int AS src_posts,
      (SELECT count(*) FROM "ConnectedAccount" WHERE "campaignId" = $1)::int AS src_accounts,
      (SELECT count(*) FROM "DriveWatchFolder" WHERE "campaignId" = $1)::int AS src_folders,
      (SELECT count(*) FROM "Campaign" WHERE "masterCampaignId" = $1)::int AS src_replicas,
      (SELECT count(*) FROM "AdminAccountConnection" WHERE "campaignId" = $1)::int AS src_admin,
      (SELECT count(*) FROM "PlatformPost" pp JOIN "ConnectedAccount" a ON a.id = pp."connectedAccountId" WHERE a."campaignId" = $1)::int AS src_pay,
      (SELECT count(*) FROM "ScheduledPost" WHERE "campaignId" = $2)::int AS dst_posts,
      (SELECT count(*) FROM "ConnectedAccount" WHERE "campaignId" = $2)::int AS dst_accounts,
      (SELECT count(*) FROM "DriveWatchFolder" WHERE "campaignId" = $2)::int AS dst_folders,
      (SELECT count(DISTINCT "folderId") FROM "DriveWatchFolder" WHERE "campaignId" = $2)::int AS dst_drive_folders,
      (SELECT count(*) FROM "PlatformPost" pp JOIN "ConnectedAccount" a ON a.id = pp."connectedAccountId" WHERE a."campaignId" = $2)::int AS dst_pay,
      (SELECT count(*) FROM "Campaign" WHERE "masterCampaignId" = $3 AND "userId" = $4 AND "archivedAt" IS NULL)::int AS owner_members,
      (SELECT count(*) FROM "ConnectedAccount" WHERE id = ANY($5::text[]) AND "campaignId" = $1)::int AS src_acc_on_src,
      (SELECT count(*) FROM "ConnectedAccount" WHERE id = ANY($5::text[]) AND "campaignId" = $2)::int AS src_acc_on_dst,
      (SELECT count(*) FROM "ConnectedAccount" WHERE id = ANY($6::text[]) AND "campaignId" = $2)::int AS dst_acc_on_dst,
      (SELECT count(*) FROM "ConnectedAccount" WHERE id = ANY($5::text[] || $6::text[])
          AND "disconnectedAt" IS NULL AND provider = 'POST_FOR_ME' AND "userId" = $4)::int AS live_p4m,
      (SELECT count(*) FROM "ScheduledPost" WHERE id = ANY($7::text[]))::int AS src_posts_existing,
      (SELECT count(*) FROM "ScheduledPost" WHERE id = ANY($8::text[]))::int AS dst_posts_existing,
      (SELECT count(*) FROM "ScheduledPost" WHERE id = ANY($7::text[]) AND "campaignId" = $1)::int AS src_posts_on_src,
      (SELECT count(*) FROM "ScheduledPost" WHERE id = ANY($7::text[]) AND "campaignId" = $2)::int AS src_posts_on_dst,
      (SELECT count(*) FROM "ScheduledPost" WHERE id = ANY($8::text[]) AND "campaignId" = $2)::int AS dst_posts_on_dst,
      (SELECT count(*) FROM "ScheduledPost" WHERE id = ANY($7::text[]) AND "driveWatchFolderId" = $9)::int AS src_posts_src_folder,
      (SELECT count(*) FROM "ScheduledPost" WHERE id = ANY($8::text[]) AND "driveWatchFolderId" = $10)::int AS dst_posts_dst_folder,
      (SELECT count(*) FROM "PostTarget" WHERE "scheduledPostId" = ANY($7::text[] || $8::text[]))::int AS pinned_targets,
      (SELECT count(*) FROM "PostTarget" t LEFT JOIN "ConnectedAccount" a ON a.id = t."connectedAccountId"
        WHERE t."scheduledPostId" = ANY($7::text[] || $8::text[]) AND a."campaignId" IS DISTINCT FROM $2)::int AS targets_off_dest`,
    SOURCE, DEST, MASTER, OWNER, SOURCE_ACCOUNTS, DEST_ACCOUNTS, SOURCE_POSTS, DEST_POSTS, SOURCE_FOLDER, DEST_FOLDER);

  const folderRows = await tx.$queryRawUnsafe<{ id: string; campaignId: string; routes: string[] }[]>(
    `SELECT id, "campaignId", ARRAY(SELECT x FROM unnest("postToAccountIds") x ORDER BY x COLLATE "C") AS routes
       FROM "DriveWatchFolder" WHERE id IN ($1, $2)`, SOURCE_FOLDER, DEST_FOLDER);
  const place = (id: string): Place => {
    const row = folderRows.find((r) => r.id === id);
    return !row ? "missing" : row.campaignId === SOURCE ? "source" : row.campaignId === DEST ? "dest" : "other";
  };
  const routeOf = (id: string) => folderRows.find((r) => r.id === id)?.routes.join(",");
  const routesIntact =
    routeOf(SOURCE_FOLDER) === [...SOURCE_ACCOUNTS].sort().join(",") &&
    routeOf(DEST_FOLDER) === [...DEST_ACCOUNTS].sort().join(",");

  // Every other FK into Campaign (first column), as the migration's G15 sweeps it.
  const fks = await tx.$queryRawUnsafe<{ tbl: string; col: string }[]>(
    `SELECT c.conrelid::regclass::text AS tbl, quote_ident(a.attname) AS col
       FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
      WHERE c.contype = 'f' AND c.confrelid = '"Campaign"'::regclass
        AND c.conrelid NOT IN ('"ConnectedAccount"'::regclass, '"ScheduledPost"'::regclass, '"DriveWatchFolder"'::regclass)
      ORDER BY 1, 2`);
  let otherFkRefs = 0;
  for (const fk of fks) {
    const hit = await one<{ n: number }>(tx, `SELECT count(*)::int AS n FROM ${fk.tbl} WHERE ${fk.col} = $1`, SOURCE);
    otherFkRefs += hit.n;
  }

  return {
    ledger,
    source: {
      exists: !!src, archived: !!src?.archived, archiveReason: src?.reason ?? null, masterCampaignIdNull: !!src && src.master === null,
      posts: counts.src_posts, accounts: counts.src_accounts, folders: counts.src_folders, otherFkRefs,
      replicas: counts.src_replicas, adminConnections: counts.src_admin, payRecords: counts.src_pay,
    },
    dest: {
      exists: !!dst, active: !!dst && !dst.archived, inMaster: dst?.master === MASTER, ownerActiveMemberRows: counts.owner_members,
      posts: counts.dst_posts, accounts: counts.dst_accounts, folders: counts.dst_folders, distinctDriveFolders: counts.dst_drive_folders, payRecords: counts.dst_pay,
    },
    accounts: {
      sourcePinnedOnSource: counts.src_acc_on_src, sourcePinnedOnDest: counts.src_acc_on_dst,
      destPinnedOnDest: counts.dst_acc_on_dst, pinnedLivePostForMe: counts.live_p4m,
    },
    folders: { sourceFolder: place(SOURCE_FOLDER), destFolder: place(DEST_FOLDER), routesIntact },
    posts: {
      sourcePinnedExisting: counts.src_posts_existing, destPinnedExisting: counts.dst_posts_existing,
      sourcePinnedOnSource: counts.src_posts_on_src, sourcePinnedOnDest: counts.src_posts_on_dst,
      destPinnedOnDest: counts.dst_posts_on_dst, sourcePinnedWithSourceFolder: counts.src_posts_src_folder,
      destPinnedWithDestFolder: counts.dst_posts_dst_folder, pinnedTargets: counts.pinned_targets,
      pinnedTargetsOffDest: counts.targets_off_dest,
    },
  };
}

function dbTargetIsProduction(): boolean {
  try {
    const u = new URL(process.env.DATABASE_URL ?? "");
    return createHash("sha256").update(u.hostname + u.pathname).digest("hex").slice(0, 16) === PRODUCTION_TARGET;
  } catch {
    return false;
  }
}

async function main(): Promise<number> {
  const db = new PrismaClient();
  try {
    const facts = await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
      const ro = await one<{ transaction_read_only: string }>(tx, "SHOW transaction_read_only");
      if (ro?.transaction_read_only !== "on") throw new Error("transaction is not read-only; refusing to read");
      return gatherFacts(tx);
    }, { timeout: 60_000 });
    const { verdict, failed } = classify(facts);
    console.log(`HIGGS_CONSOLIDATION_VERDICT=${verdict}`);
    console.log(JSON.stringify({ verdict, failed, readOnly: true, dbTargetIsProduction: dbTargetIsProduction(), facts }, null, 2));
    return verdict === "MOVED" ? 0 : verdict === "SKIPPED" ? 2 : 3;
  } finally {
    await db.$disconnect();
  }
}

if (require.main === module) {
  main().then(
    (code) => { process.exitCode = code; },
    (err: unknown) => {
      // Message only: a Prisma error can carry the connection string in its stack.
      console.error(`verifier failed: ${(err instanceof Error ? err.message : String(err)).replace(/postgres(?:ql)?:\/\/\S+/g, "[redacted]")}`);
      process.exitCode = 1;
    },
  );
}
