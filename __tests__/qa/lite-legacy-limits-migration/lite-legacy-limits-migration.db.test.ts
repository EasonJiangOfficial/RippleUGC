/**
 * The legacy Lite flag migration, run for real on a QA Postgres lane.
 *
 * Owner, 2026-10-23: the existing Lite subscribers keep their price and old
 * limits ("1. A"). `20261029000300_lite_legacy_limits` flags every user on
 * LITE with a real Stripe subscription id (`sub_...`) and nobody else: comp
 * sentinels such as `admin-override` and `dual-account-max` are not
 * subscribers and stay unflagged (2026-10-28 ruling).
 *
 * This seeds every user shape the file must flag or must leave alone, applies
 * the checked-in SQL TWICE (one transaction each, as `prisma migrate deploy`
 * does), and compares rows with row_to_json, so "untouched" means
 * byte-identical. Then it reads the caps through the real `lib/plan` gates.
 *
 * ⚠️ THE FILE FLAGS EVERY QUALIFYING USER IN THE LANE, not only the seeded
 * ones, so it refuses the shared hunt database and runs on its own lane:
 *
 *   scripts/qa/infra/createdb-lane.sh litelegacy
 *   QA_LANE=litelegacy scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/lite-legacy-limits-migration
 *   scripts/qa/infra/qa.sh tsx scripts/qa/infra/lane-db.mts drop litelegacy
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma as db } from "@/lib/prisma";
import { canCreateCampaign, canCreatePost, getCampaignLimit, remainingPostsToday } from "@/lib/plan";

const url = new URL(process.env.DATABASE_URL ?? "http://invalid");
if (!["localhost", "127.0.0.1"].includes(url.hostname) || !/^\/ripplev2_qa_[a-z0-9_]+$/.test(url.pathname)) {
  throw Error("This suite flags every qualifying user in its database: run it on a disposable QA lane");
}

const SQL = readFileSync(join(process.cwd(), "prisma/migrations/20261029000300_lite_legacy_limits/migration.sql"), "utf8")
  .split("\n").filter((l) => !l.trim().startsWith("--")).join("\n").trim();
const STATEMENTS = SQL.split(";").map((s) => s.trim()).filter(Boolean);
const apply = () => db.$transaction(STATEMENTS.map((s) => db.$executeRawUnsafe(s)));

const R = `lll${Date.now().toString(36)}`;
const id = (name: string) => `${R}-${name}`;

/** name -> the user row. Every target is LITE with a real `sub_` subscription id. */
const SHAPES = {
  // TARGETS
  liteSub: { plan: "LITE", stripeSubscriptionId: "sub_lite_paying" },
  liteSubYearly: { plan: "LITE", stripeSubscriptionId: "sub_lite_paying_yearly" },
  // LEFT ALONE
  liteAdminOverride: { plan: "LITE", stripeSubscriptionId: "admin-override" },
  liteDualAccountMax: { plan: "LITE", stripeSubscriptionId: "dual-account-max" },
  liteNoSub: { plan: "LITE", stripeSubscriptionId: null },
  proSub: { plan: "PRO", stripeSubscriptionId: "sub_pro_paying" },
  maxSub: { plan: "MAX", stripeSubscriptionId: "sub_max_paying" },
  freeSub: { plan: "FREE", stripeSubscriptionId: "sub_lapsed" },
} as const;
type Shape = keyof typeof SHAPES;
const TARGETS: Shape[] = ["liteSub", "liteSubYearly"];
const UNTOUCHED: Shape[] = ["liteAdminOverride", "liteDualAccountMax", "liteNoSub", "proSub", "maxSub", "freeSub"];
const ALL = Object.keys(SHAPES) as Shape[];
const user = (s: Shape) => id(`user-${s}`);
/** A Lite subscriber who joins AFTER the migration ran. */
const LATE = id("user-lateLite");

async function snap(): Promise<Record<string, string>> {
  const rows = await db.$queryRawUnsafe<{ id: string; j: string }[]>(
    `SELECT x.id, row_to_json(x)::text AS j FROM "User" x WHERE x.id = ANY($1::text[]) ORDER BY x.id`,
    ALL.map(user),
  );
  return Object.fromEntries(rows.map((r) => [r.id, r.j]));
}
async function flags(): Promise<Record<string, boolean>> {
  const rows = await db.user.findMany({ where: { id: { in: [...ALL.map(user), LATE] } }, select: { id: true, liteLegacyLimits: true } });
  return Object.fromEntries(rows.map((r) => [r.id, r.liteLegacyLimits]));
}

let before: Record<string, string>;
let afterFirst: Record<string, string>;
let afterSecond: Record<string, string>;
let updatedFirst: number;
let updatedSecond: number;

beforeAll(async () => {
  await db.user.createMany({
    data: ALL.map((s) => ({
      id: user(s),
      email: `${user(s)}@qa.invalid`,
      plan: SHAPES[s].plan,
      stripeSubscriptionId: SHAPES[s].stripeSubscriptionId,
      trialDecisionMade: true,
    })),
  });
  before = await snap();
  updatedFirst = (await apply())[1] as number;
  afterFirst = await snap();
  updatedSecond = (await apply())[1] as number;
  afterSecond = await snap();
  await db.user.create({
    data: { id: LATE, email: `${LATE}@qa.invalid`, plan: "LITE", stripeSubscriptionId: "sub_lite_new", trialDecisionMade: true },
  });
});

afterAll(async () => {
  await db.scheduledPost.deleteMany({ where: { userId: { in: [...ALL.map(user), LATE] } } });
  await db.user.deleteMany({ where: { id: { in: [...ALL.map(user), LATE] } } });
  await db.$disconnect();
});

describe("lite_legacy_limits on Postgres", () => {
  it("flags exactly the LITE users with a real subscription id, never a comp sentinel", async () => {
    const f = await flags();
    for (const s of TARGETS) expect(f[user(s)], s).toBe(true);
    for (const s of UNTOUCHED) expect(f[user(s)], s).toBe(false);
    // The lane may hold other qualifying users; the first run flagged at least ours.
    expect(updatedFirst).toBeGreaterThanOrEqual(TARGETS.length);
  });

  it("leaves every untouched row byte-identical", () => {
    for (const s of UNTOUCHED) expect(afterFirst[user(s)], s).toBe(before[user(s)]);
  });

  it("changes only the flag on a target row", () => {
    for (const s of TARGETS) {
      const b = JSON.parse(before[user(s)]);
      const a = JSON.parse(afterFirst[user(s)]);
      expect(a.liteLegacyLimits, s).toBe(true);
      expect({ ...a, liteLegacyLimits: false }, s).toEqual(b);
    }
  });

  it("a second run changes 0 rows", () => {
    expect(updatedSecond).toBe(0);
    expect(afterSecond).toEqual(afterFirst);
  });

  it("a Lite subscriber who joins after it never has the flag", async () => {
    expect((await flags())[LATE]).toBe(false);
  });
});

describe("the real gates read the flag from Postgres", () => {
  it("the flagged Lite subscriber keeps 3 UGC deals and 40 posts a day", async () => {
    await expect(getCampaignLimit(user("liteSub"))).resolves.toEqual({ used: 0, limit: 3 });
    await expect(remainingPostsToday(user("liteSub"))).resolves.toMatchObject({ limit: 40 });
    await expect(canCreateCampaign(user("liteSub"))).resolves.toEqual({ allowed: true });
    await expect(canCreatePost(user("liteSub"))).resolves.toEqual({ allowed: true });
  });

  it("the new Lite subscriber gets 1 UGC deal and 5 posts a day", async () => {
    await expect(getCampaignLimit(LATE)).resolves.toEqual({ used: 0, limit: 1 });
    await expect(remainingPostsToday(LATE)).resolves.toMatchObject({ limit: 5 });
  });

  it("an unflagged Lite user with no subscription id gets the new caps too", async () => {
    await expect(getCampaignLimit(user("liteNoSub"))).resolves.toEqual({ used: 0, limit: 1 });
  });

  it("a comped Lite row on a sentinel gets the new caps, not the old ones", async () => {
    for (const s of ["liteAdminOverride", "liteDualAccountMax"] as const) {
      await expect(getCampaignLimit(user(s)), s).resolves.toEqual({ used: 0, limit: 1 });
      await expect(remainingPostsToday(user(s)), s).resolves.toMatchObject({ limit: 5 });
    }
  });
});
