/**
 * The Boosted retirement data migration, run for real on a QA Postgres lane.
 *
 * Owner, 2026-10-21: "revert all boosted camapigns to normal". Answers the same
 * day: boosted deals = "Convert + in-app prompt"; credits = "Editing only, no
 * refund".
 *
 * This seeds every row shape the file must move or must leave alone, applies
 * the checked-in SQL TWICE (in one transaction each, as `prisma migrate deploy`
 * does), and compares rows with row_to_json, so "untouched" means byte-identical.
 *
 *   scripts/qa/infra/createdb-lane.sh u2
 *   QA_LANE=u2 scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/boosted-retirement-migration
 *   scripts/qa/infra/qa.sh tsx scripts/qa/infra/lane-db.mts drop u2
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma as db } from "@/lib/prisma";

const url = new URL(process.env.DATABASE_URL ?? "http://invalid");
if (!["localhost", "127.0.0.1"].includes(url.hostname) || !url.pathname.startsWith("/ripplev2_qa")) {
  throw Error("This suite writes and must run on a disposable local QA database");
}

const SQL = readFileSync(join(process.cwd(), "prisma/migrations/20261022100000_boosted_retirement_data/migration.sql"), "utf8");
const STATEMENTS = SQL.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n").split(";").map((s) => s.trim()).filter(Boolean);
const apply = () => db.$transaction(STATEMENTS.map((s) => db.$executeRawUnsafe(s)));

const R = `u2${Date.now().toString(36)}`;
const id = (name: string) => `${R}-${name}`;
const H = 3_600_000;
const now = Date.now();
const COPY = "Boosted posting has ended";

/** Rows as Postgres serialises them, keyed by id. */
async function snap(table: string, ids: string[]): Promise<Record<string, string>> {
  const rows = await db.$queryRawUnsafe<{ id: string; j: string }[]>(
    `SELECT x.id, row_to_json(x)::text AS j FROM "${table}" x WHERE x.id = ANY($1::text[]) ORDER BY x.id`, ids);
  return Object.fromEntries(rows.map((r) => [r.id, r.j]));
}

const T = {
  User: [id("creator"), id("verifier")],
  Campaign: [id("boosted"), id("boosted-archived"), id("normal")],
  ConnectedAccount: [id("acc-partner"), id("acc-blank"), id("acc-own"), id("acc-archived-partner"), id("acc-normal-partner"), id("acc-normal-own"), id("acc-normal-deauth")],
  ScheduledPost: [
    id("p-sched-past"), id("p-sched-future"), id("p-held"), id("p-published"), id("p-failed"), id("p-cancelled"), id("p-normal"),
    id("p-intent"), id("p-partner"), id("p-blank-boosted"), id("p-deauth"), id("p-rejected"), id("p-pub-none"), id("p-pub-target"), id("p-pub-op"),
    id("p-mixed"), id("p-allpub"),
    id("p-sched-posted"), id("p-pub-live"), id("p-multi"), id("p-swello-cancelled"),
  ],
  PostTarget: [
    id("t-sched-past"), id("t-held"), id("t-published"), id("t-failed"), id("t-cancelled"), id("t-normal"),
    id("t-intent"), id("t-partner"), id("t-blank-boosted"), id("t-deauth"), id("t-rejected"), id("t-pub-none"), id("t-pub-target"), id("t-pub-op"),
    id("t-mixed-pub"), id("t-mixed-unsent"), id("t-allpub"),
    id("t-sched-posted"), id("t-pub-live"), id("t-multi-a"), id("t-multi-b"), id("t-swello-cancelled"),
  ],
  DriveWatchFolder: [id("f-boosted"), id("f-archived-chose-normal"), id("f-normal")],
  SwelloCreatorMapping: [id("m-boosted"), id("m-normal"), id("m-archived")],
  SwelloAccountMapping: [id("am-boosted"), id("am-boosted-2")],
  SwelloOperation: [
    id("op-posted"), id("op-sched-posted"), id("op-pub-live"),
    id("op-multi-a"), id("op-multi-a-cancel"), id("op-multi-b"), id("op-cancelled"), id("op-cancelled-cancel"),
  ],
  CreditAccount: [id("credits")],
  CreditLedgerEntry: [id("ledger")],
};
const CLOSED = [
  id("p-sched-past"), id("p-sched-future"), id("p-held"),
  // Review finding F2: open posts whose TARGETS only the boosted rail could send.
  id("p-intent"), id("p-partner"), id("p-blank-boosted"),
  // Review finding F3: a resubmittable REJECTED row, and a PUBLISHING row with no sign it went out.
  id("p-rejected"), id("p-pub-none"),
  // Review F4 (2026-10-22): a future schedule whose OWN account's CANCEL was confirmed after it.
  id("p-swello-cancelled"),
];
// Close-out concern a (2026-10-22): an open boosted post that already published
// a target is never marked CANCELLED. It settles like derivePublishStatus.
const SETTLED: Record<string, { status: string; creativePhase: string }> = {
  [id("p-mixed")]: { status: "PARTIALLY_PUBLISHED", creativePhase: "ERROR" },
  [id("p-allpub")]: { status: "PUBLISHED", creativePhase: "POSTED" },
};
const UNTOUCHED: Partial<Record<keyof typeof T, string[]>> = {
  ScheduledPost: [
    id("p-published"), id("p-failed"), id("p-cancelled"), id("p-deauth"), id("p-pub-target"), id("p-pub-op"),
    // Review F1, F2, F4 (2026-10-22): open posts Swello posted or may still publish.
    id("p-sched-posted"), id("p-pub-live"), id("p-multi"),
  ],
  PostTarget: [
    id("t-published"), id("t-failed"), id("t-cancelled"), id("t-deauth"), id("t-pub-target"), id("t-pub-op"), id("t-mixed-pub"), id("t-allpub"),
    id("t-sched-posted"), id("t-pub-live"), id("t-multi-a"), id("t-multi-b"),
  ],
  ConnectedAccount: [id("acc-own"), id("acc-normal-partner"), id("acc-normal-own"), id("acc-normal-deauth")],
  DriveWatchFolder: [id("f-normal")],
  SwelloCreatorMapping: [id("m-archived")],
  SwelloAccountMapping: T.SwelloAccountMapping,
  SwelloOperation: T.SwelloOperation,
  CreditAccount: T.CreditAccount,
  CreditLedgerEntry: T.CreditLedgerEntry,
};
const snapAll = async (tables: Partial<Record<keyof typeof T, string[]>>) =>
  Object.fromEntries(await Promise.all(Object.entries(tables).map(async ([t, ids]) => [t, await snap(t, ids!)] as const)));

let before: Record<string, Record<string, string>>;
let afterFirst: Record<string, Record<string, string>>;
let afterSecond: Record<string, Record<string, string>>;
let secondRunCounts: number[];
let boostedUpdatedAt: Date;

async function seed() {
  const past = new Date(now - 48 * H);
  const future = new Date(now + 48 * H);
  await db.user.createMany({ data: [
    { id: id("creator"), email: `${R}-creator@qa.invalid`, plan: "PRO" },
    { id: id("verifier"), email: `${R}-verifier@qa.invalid`, adminRole: "ADMIN" },
  ] });
  const u = id("creator");
  await db.campaign.createMany({ data: [
    { id: id("boosted"), userId: u, name: "U2 boosted", fulfilment: "BOOSTED", boostedAt: null, boostUnpaidAt: past, partnerCallBookedAt: past, boostRequestedAt: past },
    { id: id("boosted-archived"), userId: u, name: "U2 boosted archived", fulfilment: "BOOSTED", boostedAt: new Date("2026-09-01T00:00:00Z"), archivedAt: past },
    { id: id("normal"), userId: u, name: "U2 normal", fulfilment: "NORMAL" },
  ] });
  const acc = (name: string, campaignId: string, platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK", provider: string, accessToken: string) =>
    ({ id: id(name), userId: u, campaignId, platform, platformUserId: `${R}:${name}`, username: name, provider, accessToken });
  await db.connectedAccount.createMany({ data: [
    acc("acc-partner", id("boosted"), "INSTAGRAM", "PARTNER", ""),
    acc("acc-blank", id("boosted"), "YOUTUBE", "META_DIRECT", " \t "),
    acc("acc-own", id("boosted"), "TIKTOK", "POST_FOR_ME", "enc:own-token"),
    acc("acc-archived-partner", id("boosted-archived"), "INSTAGRAM", "PARTNER", ""),
    acc("acc-normal-partner", id("normal"), "FACEBOOK", "PARTNER", ""),
    acc("acc-normal-own", id("normal"), "INSTAGRAM", "META_DIRECT", "enc:normal-token"),
    // A creator's own Instagram on a NORMAL deal whose token a deauthorisation
    // blanked: tokenless, but not boosted, so its post must stay.
    acc("acc-normal-deauth", id("normal"), "INSTAGRAM", "META_DIRECT", ""),
  ] });
  const post = (name: string, campaign: string, status: "SCHEDULED" | "PENDING_APPROVAL" | "PUBLISHING" | "PUBLISHED" | "FAILED" | "CANCELLED" | "REJECTED", at: Date, extra: Record<string, unknown> = {}) =>
    ({ id: id(name), userId: u, campaignId: id(campaign), description: name, scheduledAt: at, status, ...extra });
  await db.scheduledPost.createMany({ data: [
    post("p-sched-past", "boosted", "SCHEDULED", past, { premiumRail: true }),
    post("p-sched-future", "boosted", "SCHEDULED", future, { publishTransport: "SWELLO_PENDING" }),
    post("p-held", "boosted", "PENDING_APPROVAL", future, { premiumRail: true, publishJobId: `${R}-job` }),
    post("p-published", "boosted", "PUBLISHED", past, { premiumRail: true, publishTransport: "SWELLO" }),
    post("p-failed", "boosted", "FAILED", past, { premiumRail: true, publishTransport: "SWELLO" }),
    post("p-cancelled", "boosted", "CANCELLED", past, { premiumRail: true }),
    post("p-normal", "normal", "SCHEDULED", future),
    // F2: the reviewer's shape. premiumRail false, no transport, a live job, and
    // a target with explicit Swello intent (here on the creator's OWN account,
    // so only the intent clause can match it).
    post("p-intent", "normal", "SCHEDULED", future, { publishJobId: "j1" }),
    post("p-partner", "normal", "SCHEDULED", future),
    post("p-blank-boosted", "boosted", "SCHEDULED", future),
    post("p-deauth", "normal", "SCHEDULED", future),
    // F3.
    post("p-rejected", "boosted", "REJECTED", future, { premiumRail: true }),
    post("p-pub-none", "boosted", "PUBLISHING", past, { premiumRail: true, publishTransport: "SWELLO" }),
    post("p-pub-target", "boosted", "PUBLISHING", past, { premiumRail: true, publishTransport: "SWELLO" }),
    post("p-pub-op", "boosted", "PUBLISHING", past, { premiumRail: true, publishTransport: "SWELLO" }),
    // Concern a: one target already PUBLISHED, one still unsent, a live job.
    post("p-mixed", "boosted", "SCHEDULED", past, { premiumRail: true, publishJobId: `${R}-job-mixed`, creativePhase: "FILMING" }),
    // Every target published but the post never settled.
    post("p-allpub", "boosted", "PENDING_APPROVAL", past, { publishTransport: "SWELLO", creativePhase: "EDITING" }),
    // F1: SCHEDULED, but its Swello operation saw it post (the status sync that
    // would have settled it is gone). It must never read CANCELLED.
    post("p-sched-posted", "boosted", "SCHEDULED", past, { premiumRail: true, publishTransport: "SWELLO" }),
    // F2: PUBLISHING, Swello still "in progress" two hours after its slot.
    post("p-pub-live", "boosted", "PUBLISHING", past, { premiumRail: true, publishTransport: "SWELLO" }),
    // F4: two accounts; account A's schedule was cancelled, account B's is still live.
    post("p-multi", "boosted", "SCHEDULED", future, { premiumRail: true, publishTransport: "SWELLO" }),
    // F4 control: the one account's live schedule has a later confirmed CANCEL.
    post("p-swello-cancelled", "boosted", "SCHEDULED", future, { premiumRail: true, publishTransport: "SWELLO" }),
  ] });
  const intent = { igFacebookCrosspost: false, swelloUseAccountDefaults: true, swelloTrialReel: true, tiktokSoundUrl: "https://sound.example.invalid/1" };
  /** The columns (b) clears that do NOT make the normal rail refuse a post. */
  const inert = { swelloUseAccountDefaults: false, swelloTrialReel: true, tiktokSoundUrl: "https://sound.example.invalid/1" };
  const target = (name: string, postName: string, account: string, status: "SCHEDULED" | "PENDING_APPROVAL" | "PUBLISHING" | "PUBLISHED" | "FAILED" | "REJECTED", extra: Record<string, unknown> = {}) =>
    ({ id: id(name), scheduledPostId: id(postName), connectedAccountId: id(account), status, ...extra });
  await db.postTarget.createMany({ data: [
    target("t-sched-past", "p-sched-past", "acc-partner", "SCHEDULED", { swelloUseAccountDefaults: true }),
    target("t-held", "p-held", "acc-own", "PENDING_APPROVAL"),
    target("t-published", "p-published", "acc-partner", "PUBLISHED", { ...intent, platformPostId: "remote-1", publishedAt: past }),
    target("t-failed", "p-failed", "acc-partner", "FAILED", intent),
    target("t-cancelled", "p-cancelled", "acc-partner", "SCHEDULED", intent),
    target("t-normal", "p-normal", "acc-normal-own", "SCHEDULED", { ...inert, igTrialReelType: "SHARE" }),
    target("t-intent", "p-intent", "acc-normal-own", "SCHEDULED", { igFacebookCrosspost: false }),
    target("t-partner", "p-partner", "acc-normal-partner", "SCHEDULED"),
    target("t-blank-boosted", "p-blank-boosted", "acc-blank", "SCHEDULED"),
    target("t-deauth", "p-deauth", "acc-normal-deauth", "SCHEDULED"),
    target("t-rejected", "p-rejected", "acc-partner", "REJECTED"),
    target("t-pub-none", "p-pub-none", "acc-partner", "PUBLISHING"),
    target("t-pub-target", "p-pub-target", "acc-partner", "PUBLISHING", { providerPostId: "remote-2" }),
    target("t-pub-op", "p-pub-op", "acc-partner", "PUBLISHING"),
    target("t-mixed-pub", "p-mixed", "acc-own", "PUBLISHED", { platformPostId: "remote-3", publishedAt: past }),
    target("t-mixed-unsent", "p-mixed", "acc-partner", "SCHEDULED"),
    target("t-allpub", "p-allpub", "acc-own", "PUBLISHED", { platformPostId: "remote-4", publishedAt: past }),
    // Own token accounts: what holds these back is the Swello journal alone.
    target("t-sched-posted", "p-sched-posted", "acc-own", "SCHEDULED"),
    target("t-pub-live", "p-pub-live", "acc-own", "PUBLISHING"),
    target("t-multi-a", "p-multi", "acc-own", "SCHEDULED"),
    target("t-multi-b", "p-multi", "acc-normal-own", "SCHEDULED"),
    target("t-swello-cancelled", "p-swello-cancelled", "acc-partner", "SCHEDULED"),
  ] });
  await db.driveWatchFolder.createMany({ data: [
    { id: id("f-boosted"), userId: u, campaignId: id("boosted"), folderId: `${R}-fb`, folderName: "Boosted", premiumRail: true, igFacebookCrosspost: true, swelloUseAccountDefaults: true, swelloTrialReel: false, tiktokSoundUrl: "https://sound.example.invalid/2", igTrialReelType: "SHARE", postToAccountIds: [id("acc-own"), id("acc-partner")] },
    { id: id("f-archived-chose-normal"), userId: u, campaignId: id("boosted-archived"), folderId: `${R}-fa`, folderName: "Chose normal", premiumRail: false, postToAccountIds: [id("acc-own")] },
    { id: id("f-normal"), userId: u, campaignId: id("normal"), folderId: `${R}-fn`, folderName: "Normal", postToAccountIds: [id("acc-normal-own")] },
  ] });
  const mapping = (name: string, campaign: string, remote: number, revokedAt: Date | null) =>
    ({ id: id(name), remoteCreatorId: remote, creatorUserId: u, campaignId: id(campaign), verifiedByUserId: id("verifier"), revokedAt });
  await db.swelloCreatorMapping.createMany({ data: [
    mapping("m-boosted", "boosted", 9_100_001, null),
    mapping("m-normal", "normal", 9_100_002, null),
    mapping("m-archived", "boosted-archived", 9_100_003, new Date("2026-09-15T00:00:00Z")),
  ] });
  // F3: a PUBLISHING row whose only sign it went out is a Swello operation
  // that saw it post. It must stay as it is.
  await db.swelloAccountMapping.create({ data: {
    id: id("am-boosted"), remoteAccountId: 9_200_001, creatorMappingId: id("m-boosted"), platform: "INSTAGRAM", schedulable: true, observedAt: past,
  } });
  await db.swelloAccountMapping.create({ data: {
    id: id("am-boosted-2"), remoteAccountId: 9_200_002, creatorMappingId: id("m-boosted"), platform: "INSTAGRAM", schedulable: true, observedAt: past,
  } });
  const op = (name: string, postName: string, mapping: string, action: string, data: Record<string, unknown>) => ({
    id: id(name), scheduledPostId: id(postName), accountMappingId: id(mapping), action, revision: 1,
    requestHash: "h", requestBody: {}, clientReference: `${R}-ref-${name}`, idempotencyKey: `${R}-idem-${name}`,
    remoteAccountId: mapping === "am-boosted" ? 9_200_001 : 9_200_002, ...data,
  });
  const earlier = new Date(now - 2 * H);
  const later = new Date(now - H);
  // createMany keeps the explicit createdAt, so "CANCEL made after the schedule" is exact.
  await db.swelloOperation.createMany({ data: [
    op("op-posted", "p-pub-op", "am-boosted", "SCHEDULE", { state: "RECEIPT_CONFIRMED", remoteStatus: "posted", remotePostedAt: past }),
    op("op-sched-posted", "p-sched-posted", "am-boosted", "SCHEDULE", { state: "RECEIPT_CONFIRMED", remoteStatus: "posted", remotePostedAt: new Date(now - 3 * H) }),
    op("op-pub-live", "p-pub-live", "am-boosted", "SCHEDULE", { state: "RECEIPT_CONFIRMED", remoteStatus: "in progress", remoteScheduledFor: new Date(now - 2 * H) }),
    op("op-multi-a", "p-multi", "am-boosted", "SCHEDULE", { state: "RECEIPT_CONFIRMED", remoteStatus: "scheduled", remoteScheduledFor: future, createdAt: earlier }),
    op("op-multi-a-cancel", "p-multi", "am-boosted", "CANCEL", { state: "CANCEL_CONFIRMED", createdAt: later }),
    op("op-multi-b", "p-multi", "am-boosted-2", "SCHEDULE", { state: "RECEIPT_CONFIRMED", remoteStatus: "scheduled", remoteScheduledFor: future, createdAt: earlier }),
    op("op-cancelled", "p-swello-cancelled", "am-boosted", "SCHEDULE", { state: "RECEIPT_CONFIRMED", remoteScheduledFor: future, createdAt: earlier }),
    op("op-cancelled-cancel", "p-swello-cancelled", "am-boosted", "CANCEL", { state: "CANCEL_CONFIRMED", createdAt: later }),
  ] });
  await db.creditAccount.create({ data: { id: id("credits"), userId: u, balanceCredits: 40, planBalanceCredits: 40 } });
  await db.creditLedgerEntry.create({ data: {
    id: id("ledger"), creditAccountId: id("credits"), userId: u, type: "DEBIT", amountCredits: -60, balanceAfterCredits: 40,
    rateVersion: 1, action: "BOOSTED_CAMPAIGN", refType: "Campaign", refId: id("boosted"), idempotencyKey: `${R}-boost-debit`,
  } });
  boostedUpdatedAt = (await db.campaign.findUniqueOrThrow({ where: { id: id("boosted") }, select: { updatedAt: true } })).updatedAt;
}

beforeAll(async () => {
  await seed();
  before = await snapAll(T);
  await apply();
  afterFirst = await snapAll(T);
  secondRunCounts = await apply();
  afterSecond = await snapAll(T);
});

afterAll(async () => {
  await db.swelloOperation.deleteMany({ where: { id: { in: T.SwelloOperation } } });
  await db.swelloAccountMapping.deleteMany({ where: { id: { in: T.SwelloAccountMapping } } });
  await db.swelloCreatorMapping.deleteMany({ where: { id: { in: T.SwelloCreatorMapping } } });
  await db.creditLedgerEntry.deleteMany({ where: { id: { in: T.CreditLedgerEntry } } });
  await db.creditAccount.deleteMany({ where: { id: { in: T.CreditAccount } } });
  await db.user.deleteMany({ where: { id: { in: T.User } } });
  await db.$disconnect();
});

describe("boosted_retirement_data on Postgres", () => {
  it("cancels exactly the unsent boosted-shaped posts, clears the job, and logs the copy once each", async () => {
    const posts = await db.scheduledPost.findMany({ where: { id: { in: T.ScheduledPost } }, select: { id: true, status: true, publishJobId: true } });
    const byId = Object.fromEntries(posts.map((p) => [p.id, p]));
    for (const pid of CLOSED) expect(byId[pid], pid).toMatchObject({ status: "CANCELLED", publishJobId: null });
    expect(byId[id("p-normal")].status).toBe("SCHEDULED");
    expect(byId[id("p-deauth")].status).toBe("SCHEDULED");
    expect(byId[id("p-pub-target")].status).toBe("PUBLISHING");
    expect(byId[id("p-pub-op")].status).toBe("PUBLISHING");
    // Review F1, F2, F4: Swello posted it, or may still publish it.
    expect(byId[id("p-sched-posted")].status).toBe("SCHEDULED");
    expect(byId[id("p-pub-live")].status).toBe("PUBLISHING");
    expect(byId[id("p-multi")].status).toBe("SCHEDULED");

    const logs = await db.postLog.findMany({ where: { scheduledPostId: { in: T.ScheduledPost } }, select: { scheduledPostId: true, level: true, message: true } });
    expect(logs.map((l) => l.scheduledPostId).sort()).toEqual([...CLOSED, ...Object.keys(SETTLED)].sort());
    for (const l of logs) expect(l).toMatchObject({ level: "INFO", message: COPY });
  });

  it("never marks a post that published a target CANCELLED: it settles PARTIALLY_PUBLISHED or PUBLISHED, its unsent target cancelled", async () => {
    const posts = await db.scheduledPost.findMany({ where: { id: { in: Object.keys(SETTLED) } }, select: { id: true, status: true, creativePhase: true, publishJobId: true } });
    expect(posts).toHaveLength(2);
    for (const p of posts) expect(p, p.id).toMatchObject({ ...SETTLED[p.id], publishJobId: null });
    const t = await db.postTarget.findMany({ where: { id: { in: [id("t-mixed-pub"), id("t-mixed-unsent"), id("t-allpub")] } }, select: { id: true, status: true } });
    expect(Object.fromEntries(t.map((x) => [x.id, x.status]))).toEqual({
      [id("t-mixed-pub")]: "PUBLISHED",
      [id("t-mixed-unsent")]: "CANCELLED",
      [id("t-allpub")]: "PUBLISHED",
    });
  });

  it("cancels the unsent targets of those posts and keeps their intent as history", async () => {
    const closedTargets = [id("t-sched-past"), id("t-held"), id("t-intent"), id("t-partner"), id("t-blank-boosted"), id("t-rejected"), id("t-pub-none"), id("t-swello-cancelled")];
    const t = await db.postTarget.findMany({ where: { id: { in: closedTargets } }, select: { id: true, status: true, swelloUseAccountDefaults: true, igFacebookCrosspost: true } });
    expect(t).toHaveLength(closedTargets.length);
    for (const x of t) expect(x.status, x.id).toBe("CANCELLED");
    expect(t.find((x) => x.id === id("t-sched-past"))?.swelloUseAccountDefaults).toBe(true);
    expect(t.find((x) => x.id === id("t-intent"))?.igFacebookCrosspost).toBe(false);
  });

  // SPEC CHANGE (review F2): an open post whose target carries EXPLICIT intent
  // is closed out by (a) now, so (b) only ever clears the inert columns.
  it("clears the inert Swello columns on an open normal post's target, keeps igTrialReelType and the status", async () => {
    const t = await db.postTarget.findUniqueOrThrow({ where: { id: id("t-normal") } });
    expect(t).toMatchObject({ status: "SCHEDULED", igFacebookCrosspost: null, swelloUseAccountDefaults: null, swelloTrialReel: null, tiktokSoundUrl: null, igTrialReelType: "SHARE" });
  });

  it("never leaves an open post that the normal rail would send to a partner or with Swello intent", async () => {
    const open = await db.postTarget.count({ where: {
      scheduledPostId: { in: T.ScheduledPost },
      scheduledPost: { status: { in: ["SCHEDULED", "PENDING_APPROVAL", "REJECTED"] } },
      OR: [{ swelloUseAccountDefaults: true }, { igFacebookCrosspost: { not: null } }, { connectedAccount: { provider: "PARTNER" } }],
    } });
    expect(open).toBe(0);
  });

  it("clears every Swello intent column on the Drive folder, keeps igTrialReelType", async () => {
    const f = await db.driveWatchFolder.findUniqueOrThrow({ where: { id: id("f-boosted") } });
    expect(f).toMatchObject({ premiumRail: null, igFacebookCrosspost: null, swelloUseAccountDefaults: null, swelloTrialReel: null, tiktokSoundUrl: null, igTrialReelType: "SHARE" });
  });

  it("empties the stored posting accounts of a boosted-rail folder, keeps a folder that chose the normal rail", async () => {
    const f = await db.driveWatchFolder.findMany({ where: { id: { in: T.DriveWatchFolder } }, select: { id: true, postToAccountIds: true } });
    const accountsOf = Object.fromEntries(f.map((x) => [x.id, x.postToAccountIds]));
    expect(accountsOf[id("f-boosted")]).toEqual([]);
    expect(accountsOf[id("f-archived-chose-normal")]).toEqual([id("acc-own")]);
    expect(accountsOf[id("f-normal")]).toEqual([id("acc-normal-own")]);
  });

  it("detaches only the PARTNER and tokenless rows on BOOSTED deals, and never disconnects", async () => {
    const rows = await db.connectedAccount.findMany({ where: { id: { in: T.ConnectedAccount } }, select: { id: true, campaignId: true, disconnectedAt: true } });
    const campaignOf = Object.fromEntries(rows.map((r) => [r.id, r.campaignId]));
    expect(campaignOf).toEqual({
      [id("acc-partner")]: null,
      [id("acc-blank")]: null,
      [id("acc-archived-partner")]: null,
      [id("acc-own")]: id("boosted"),
      [id("acc-normal-partner")]: id("normal"),
      [id("acc-normal-own")]: id("normal"),
      [id("acc-normal-deauth")]: id("normal"),
    });
    for (const r of rows) expect(r.disconnectedAt).toBeNull();
  });

  it("converts both BOOSTED deals to NORMAL and keeps a non-null boostedAt marker", async () => {
    const c = await db.campaign.findMany({ where: { id: { in: T.Campaign } } });
    const byId = Object.fromEntries(c.map((x) => [x.id, x]));
    for (const cid of [id("boosted"), id("boosted-archived")]) expect(byId[cid]).toMatchObject({ fulfilment: "NORMAL", boostUnpaidAt: null });
    expect(byId[id("boosted")].boostedAt?.toISOString()).toBe(boostedUpdatedAt.toISOString());
    expect(byId[id("boosted-archived")].boostedAt?.toISOString()).toBe("2026-09-01T00:00:00.000Z");
    expect(byId[id("boosted-archived")].archivedAt).not.toBeNull();
    expect(byId[id("boosted")].partnerCallBookedAt).not.toBeNull();
    expect(byId[id("boosted")].boostRequestedAt).not.toBeNull();
  });

  it("revokes every unrevoked mapping, keeps the rows and an earlier revocation", async () => {
    const m = await db.swelloCreatorMapping.findMany({ where: { id: { in: T.SwelloCreatorMapping } } });
    expect(m).toHaveLength(3);
    for (const x of m) expect(x.revokedAt).not.toBeNull();
    expect(m.find((x) => x.id === id("m-archived"))?.revokedAt?.toISOString()).toBe("2026-09-15T00:00:00.000Z");
  });

  it("leaves PUBLISHED, FAILED and CANCELLED rows, a PUBLISHING row that went out, a deauthorised own account's post, kept accounts, the normal folder, Swello journals and the ledger byte-identical", () => {
    for (const [table, ids] of Object.entries(UNTOUCHED)) {
      for (const rid of ids!) {
        expect(before[table][rid], `${table} ${rid} was seeded`).toBeDefined();
        expect(afterSecond[table][rid], `${table} ${rid}`).toBe(before[table][rid]);
      }
    }
  });

  it("a second run changes 0 rows", () => {
    expect(secondRunCounts).toEqual(STATEMENTS.map(() => 0));
    expect(afterSecond).toEqual(afterFirst);
  });
});
