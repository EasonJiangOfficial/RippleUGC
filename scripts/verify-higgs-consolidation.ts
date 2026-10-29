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
 * shell the creator deleted (before or after the move) does not count against it. Targets and
 * pay rows are checked by pinned id, as the migration's G13/G17 are: a pinned post that carried
 * a target and is gone, or a lost pay row, reads as PARTIAL even when new rows grew meanwhile.
 *
 * ⚠️ RUN IT RIGHT AFTER THE DEPLOY. The verdict is only meaningful then. Ordinary later edits
 * recreate pinned target ids (PATCH /api/posts/[id] deletes and recreates the targets of a post
 * with nothing published) or delete pinned rows, so days later a real MOVED can read PARTIAL.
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
// The migration's pinned PostTarget (33 + 45) and PlatformPost (31 + 57) ids, sorted as
// Postgres COLLATE "C" sorts them. Every one must still exist; new rows may join them.
export const SOURCE_TARGETS = [
  "cmrtzxi0t0004qn0oy58r7402", "cmrtzxi0t0005qn0o4or57itw", "cmrtzxi0t0006qn0ozmvoooxu", "cmrtzxj5g000bqn0o1rxq13ky",
  "cmrtzxj5g000cqn0o13ur77i8", "cmrtzxj5g000dqn0oj20b2h94", "cmrtzxkgx000iqn0ov7taz4ge", "cmrtzxkgx000jqn0o1hqzuc47",
  "cmrtzxkgx000kqn0obfoyfw1g", "cmrtzxlpa000pqn0owrr73rui", "cmrtzxlpa000qqn0oc857qspl", "cmrtzxlpa000rqn0o4nu8owds",
  "cmrux8319001imx0o6cnpe1fw", "cmrux8319001jmx0odbmqvmh3", "cmrux8319001kmx0oisi2jf3p", "cmrux844r001pmx0oevgc5x1g",
  "cmrux844r001qmx0oo3omtioy", "cmrux844r001rmx0oy1ql9xzx", "cmrux857u001wmx0o5lr3mt2k", "cmrux857u001xmx0o7f2o96lp",
  "cmrux857u001ymx0os536s0mo", "cmrux86e80023mx0of3nppwdc", "cmrux86e80024mx0olyfhdd4m", "cmrux86e80025mx0o9565bv51",
  "cmrux87eg002amx0o0zhlnxvl", "cmrux87eg002bmx0ouaponqwy", "cmrux87eg002cmx0ovvprqr73", "cmrux88m1002hmx0owcut49dl",
  "cmrux88m1002imx0oal7g4en4", "cmrux88m1002jmx0o4p6vjz2j", "cmrvgikp400drnr0okfidfbxb", "cmrvgikp400dsnr0omp7arzu9",
  "cmrvgikp400dtnr0oycm5w4an",
];
export const DEST_TARGETS = [
  "cmqzx637o0009lf04dmm8azay", "cmqzx637o000alf04llks6vzb", "cmqzx637o000blf04pzw1i6ml", "cmqzxursi0000l804bi76bws6",
  "cmqzxursi0001l804dko0pztq", "cmqzxursi0002l804sow06nd4", "cmr0ymgnq0abep511ykxrr8sr", "cmr0ymgnq0abfp511nnthbarg",
  "cmr0ymgnq0abgp511a56eip0w", "cmr0ymiig0ablp511110jk3o8", "cmr0ymiig0abmp511ki9clfxy", "cmr0ymiig0abnp511unu5w692",
  "cmru059kp000wqn0od1cft5vo", "cmru059kp000xqn0o4bvcmjrp", "cmru059kp000yqn0o2n35jlmn", "cmru05agw0013qn0oiwx2iglr",
  "cmru05agw0014qn0ortms8j98", "cmru05agw0015qn0o50hfecdh", "cmru05bji001aqn0o4iw07g10", "cmru05bji001bqn0o5r4y9lia",
  "cmru05bji001cqn0oasos8wb1", "cmru05cm6001hqn0osw46dgrv", "cmru05cm6001iqn0ozwim4r2b", "cmru05cm6001jqn0on06us86e",
  "cmrv8asal0004nr0o85df61r3", "cmrv8asal0005nr0ofoy3t6f0", "cmrv8asal0006nr0o0soyayku", "cmrv8atry000bnr0omkppp2ao",
  "cmrv8atry000cnr0orsyhge4x", "cmrv8atry000dnr0orevn972l", "cmrv8av7a000inr0o1xr8ckwk", "cmrv8av7a000jnr0omzryni28",
  "cmrv8av7a000knr0ojtj8d7wq", "cmrv8awnh000pnr0ons3jjyyv", "cmrv8awnh000qnr0od5q0ptcr", "cmrv8awnh000rnr0o2ylc2oq3",
  "cmrv8axzz000wnr0olxc8j7mb", "cmrv8axzz000xnr0ogo1384fb", "cmrv8axzz000ynr0owa5vyt7z", "cmrv8azbu0013nr0ovz37gutx",
  "cmrv8azbu0014nr0o5srw6177", "cmrv8azbu0015nr0ong5cz1b7", "cmrvgijm500dknr0okkh9a0v5", "cmrvgijm500dlnr0o0pd02sg0",
  "cmrvgijm500dmnr0o3xmrsv5p",
];
export const SOURCE_PAY = [
  "cmqzib89j000lky0498ktrsyv", "cmqzib8cb000nky04ft7b2tqe", "cmqzih6e5000nkm0ajob20ywa", "cmqzih6fa000pkm0amzqttft1",
  "cmqzik7pu002pjr04iprn1y76", "cmqzik7qq002rjr04y79jc6hj", "cmrum289m007pn00oqp5desk3", "cmrum28eh007tn00o5bulz6x6",
  "cmrum28ig007xn00oj4umcluy", "cmrusv7al00gyn00ound8i191", "cmrusv7ex00h2n00odeq7d4j0", "cmrusv7iv00h6n00o7eujgpz0",
  "cmrv15vph010kn00oel3iex72", "cmrv15vuj010on00o384cdp07", "cmrv15vyo010sn00o9ub5qduo", "cmrvzwqp3007cs80oly5tx5hw",
  "cmrvzwqu0007gs80o3puc81rk", "cmrvzwqx5007ks80on5lakaxj", "cmrzuein200hts59v0fk0lksg", "cmrzuek4400hxs59vl6mzoaee",
  "cmrzuf7uz00jps59v58akzijv", "cmrzuf9dd00jts59vdumdidwl", "cmrzufuhb00lds59v3t95kips", "cmrzufvyb00lhs59vfdmp744a",
  "cms1gzk8o05tkqo0ol90b5pej", "cms1gzoct05uoqo0o10ult66w", "cms34liv405asmg0oaez7hcxi", "cms34lloc05c0mg0o4i8xgvgf",
  "cms4k1kz102gxpm0oop232jvb", "cms4k1o4m02i9pm0owjx6sa91", "cms5q3bit0byvru0or8v3yf8w",
];
export const DEST_PAY = [
  "cmqzhfrr90013kt0b0057dlb6", "cmqzhfrum0015kt0b1y44cnj5", "cmqzhl0mb000xhu0apmfw975q", "cmqzhl0n9000zhu0abh4e5v7n",
  "cmqzhn4y2002lhu0adx10lqqk", "cmqzhn4yz002nhu0a7l0m6skx", "cmqzxzhvq001lp111t8k3pcxj", "cmqzxzi2x001rp11108hugflq",
  "cmr028ywg00igp511g1fyjyt9", "cmr028z2z00imp511tjm850na", "cmr0a13vj080np5119x7wfmju", "cmr0yit86000tjy0480wl09nj",
  "cmr10xjn201tcny119vr6yvij", "cmr10xjvf01tiny1172saekqp", "cmr19uugl000dp911qsxbcx11", "cmr19uulq000jp911rrxgof9k",
  "cmr1ix95l01fdob11r55gq98j", "cmr2hkrzi0007pk11yztf9zsl", "cmr2qhz3q0074qa11dcp26k7u", "cmr2vbnlt00beqa11jsda0jxp",
  "cmrujv58u005gn00ohtr9rddn", "cmrujv5ee005kn00of79dbbwj", "cmrujv5ja005on00of731lkcm", "cmruwvk6v00q3n00ogceufws9",
  "cmruwvkbd00q7n00ow8ij00d4", "cmruwvkfh00qbn00o4cm4timl", "cmrv7x1qe0007t40ownjxdivq", "cmrv7x1ue000bt40odo6zdky5",
  "cmrv7x1xf000ft40ocxwsj9mz", "cmrvx3l72003xs80ocpx2k7em", "cmrvx3lcq0041s80oazqis2sa", "cmrvx3lhp0045s80owc667fcu",
  "cmrwglyys006dni0odl97uswe", "cmrwglz3e006hni0oswbdeiqr", "cmrwglz7t006lni0o4nt9zbfv", "cmrwn2kp7004knh0oazbp0oq2",
  "cmrwn2ku9004onh0osd68t8pf", "cmrwn2kzs004snh0ok09gvcx3", "cmrwtick4000dmy0osbropkjr", "cmrwticpx000hmy0orqjpb0dk",
  "cmrwticub000lmy0ozyfuqf24", "cmryo7hua06b3s20obbfl3xx1", "cmryo7hw106b7s20onspgvqb8", "cmryo7hxn06bbs20oslz9u2sg",
  "cmryo7lwm06czs20ov0l4ijqm", "cmryo7lyp06d3s20od0ta0yui", "cmryo7m0h06d7s20ooef9lpmn", "cmryo7pn506ers20ohxtq17jg",
  "cmryo7pow06evs20oa54bycbj", "cmryo7pqm06ezs20owzakttkh", "cmrzu9drd004vs59vt4sa1vkf", "cmrzu9iyf0057s59ve9c53dsa",
  "cmrzua39h006ls59vmjhrarik", "cmrzuflf600kps59v48gcq1ua", "cmrzufmyn00kts59vp71j7gkt", "cmrzufoih00kxs59vz6nv1h6l",
  "cmvrsmzfs0smrkz0x4q0v0jg1",
];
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
    /** Pinned PlatformPost ids (all 88) on an account of this deal. */
    pinnedPayRecords: number;
  };
  accounts: { sourcePinnedOnSource: number; sourcePinnedOnDest: number; destPinnedOnDest: number; pinnedLivePostForMe: number };
  folders: { sourceFolder: Place; destFolder: Place; routesIntact: boolean };
  posts: {
    /** Pinned ids that still exist, on any deal. */
    sourcePinnedExisting: number; destPinnedExisting: number;
    sourcePinnedOnSource: number; sourcePinnedOnDest: number; destPinnedOnDest: number;
    sourcePinnedWithSourceFolder: number; destPinnedWithDestFolder: number;
    /** Pinned PostTarget ids (all 78) still on a pinned post; targets on the pinned posts off dest. */
    pinnedTargets: number; pinnedTargetsOffDest: number;
  };
};

const PINNED_TARGETS = SOURCE_TARGETS.length + DEST_TARGETS.length;
const PINNED_PAY = SOURCE_PAY.length + DEST_PAY.length;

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
    [`targets: all ${PINNED_TARGETS} pinned targets on the pinned posts`, f.posts.pinnedTargets === PINNED_TARGETS],
    ["targets: every account on dest", f.posts.pinnedTargetsOffDest === 0],
    [`pay: all ${PINNED_PAY} pinned records on dest`, f.dest.pinnedPayRecords === PINNED_PAY],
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
      (SELECT count(*) FROM "PostTarget" WHERE id = ANY($11::text[]) AND "scheduledPostId" = ANY($7::text[] || $8::text[]))::int AS pinned_targets,
      (SELECT count(*) FROM "PlatformPost" pp JOIN "ConnectedAccount" a ON a.id = pp."connectedAccountId"
        WHERE pp.id = ANY($12::text[]) AND a."campaignId" = $2)::int AS dst_pinned_pay,
      (SELECT count(*) FROM "PostTarget" t LEFT JOIN "ConnectedAccount" a ON a.id = t."connectedAccountId"
        WHERE t."scheduledPostId" = ANY($7::text[] || $8::text[]) AND a."campaignId" IS DISTINCT FROM $2)::int AS targets_off_dest`,
    SOURCE, DEST, MASTER, OWNER, SOURCE_ACCOUNTS, DEST_ACCOUNTS, SOURCE_POSTS, DEST_POSTS, SOURCE_FOLDER, DEST_FOLDER,
    [...SOURCE_TARGETS, ...DEST_TARGETS], [...SOURCE_PAY, ...DEST_PAY]);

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
      pinnedPayRecords: counts.dst_pinned_pay,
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
    console.log("Valid only right after the deploy: later edits change pinned rows (see the header).");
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
