import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Platform } from "@prisma/client";
import { makeTestPrisma } from "./db";

// A deterministic seam for interleaving REAL code: the app client is the test
// client wrapped in a query extension. When a gate is armed, the first
// statement it matches pauses (before or after running) until released.
type Gate = { match: (sql: string) => boolean; phase: "before" | "after"; fired: boolean; reached: () => void; release: Promise<void> };
const seam = vi.hoisted(() => ({ gate: null as Gate | null, errors: [] as string[], ops: [] as string[], mappingCreates: 0 }));
vi.mock("@/lib/prisma", async () => {
  const base = (await import("./db")).makeTestPrisma();
  const sqlOf = (args: unknown): string => {
    if (Array.isArray(args)) {
      const first = args[0] as { raw?: readonly string[]; strings?: readonly string[] } | string;
      return typeof first === "string" ? first : (first?.raw ?? first?.strings ?? []).join("?");
    }
    const s = args as { strings?: readonly string[]; sql?: string } | undefined;
    return s?.sql ?? (s?.strings ?? []).join("?");
  };
  const prisma = base.$extends({ query: { async $allOperations({ model, operation, args, query }) {
    const label = model ? `${model}.${operation}` : `${operation} ${sqlOf(args)}`;
    seam.ops.push(label);
    if (model === "SwelloCreatorMapping" && operation === "create") seam.mappingCreates += 1;
    const gate = seam.gate;
    const hit = !!gate && !gate.fired && gate.match(label);
    if (hit && gate.phase === "before") { gate.fired = true; gate.reached(); await gate.release; }
    try {
      const result = await query(args);
      if (hit && gate.phase === "after") { gate.fired = true; gate.reached(); await gate.release; }
      return result;
    } catch (error) {
      seam.errors.push(`${label}: ${String((error as Error).message)}`);
      throw error;
    }
  } } });
  return { prisma };
});
import { verifySwelloCreatorMapping, syncVerifiedSwelloAccounts } from "@/lib/swello/account-mapping";
import { runSwelloAutoLink } from "@/lib/swello/auto-link";
import { prisma as appDb } from "@/lib/prisma";

/** Arm a one-shot gate; returns when-reached and a release function. */
function arm(match: (sql: string) => boolean, phase: Gate["phase"]) {
  let reached!: () => void, release!: () => void;
  const reachedP = new Promise<void>(r => (reached = r));
  const releaseP = new Promise<void>(r => (release = r));
  seam.gate = { match, phase, fired: false, reached, release: releaseP };
  return { reached: reachedP, release: () => { release(); seam.gate = null; } };
}
const MAPPING_ROW_LOCK = (sql: string) => sql.includes(`FROM "SwelloCreatorMapping" WHERE id=`) && sql.includes("FOR UPDATE");

// Production 2026-10-05: Swello creator 42 "Kent" backs two customers' boosted
// deals (Higgsfield, Invo). One creator may back several deals; one remote
// account may belong to only one of them.
const db = makeTestPrisma();
const admin = "shared-test-admin", userA = "shared-test-user-a", userB = "shared-test-user-b";
const campA = "shared-test-campaign-a", campB = "shared-test-campaign-b";
const X = 987800, Y = 987900;
type Acc = { id: number; platform: "instagram" | "tiktok" | "youtube"; username: string };
const acc = (a: Acc) => ({ ...a, schedulable: true, unschedulable_reason: null, facebook_linked: false });
const snapshot = (creators: { id: number; accounts: Acc[] }[]) => ({ data: {
  creators: creators.map(c => ({ id: c.id, name: "display-only", status: "active", accounts: c.accounts.map(acc) })), unassigned_accounts: [],
} });
const KENT: Acc[] = [{ id: 987801, platform: "instagram", username: "kenthustles" }, { id: 987802, platform: "tiktok", username: "kentinvests" }, { id: 987803, platform: "youtube", username: "investingwithkent007" }];
const verify = (campaignId: string, creatorUserId: string, remoteCreatorId: number, remote = snapshot([{ id: X, accounts: KENT }, { id: Y, accounts: [] }])) =>
  verifySwelloCreatorMapping({ remoteCreatorId, creatorUserId, campaignId, adminUserId: admin }, remote);

async function clear() {
  await db.swelloAccountMapping.deleteMany(); await db.swelloCreatorMapping.deleteMany();
  await db.adminAccountConnection.deleteMany({ where: { creatorUserId: { in: [userA, userB] } } });
  await db.connectedAccount.deleteMany({ where: { userId: { in: [userA, userB] } } });
  await db.campaign.deleteMany({ where: { id: { in: [campA, campB] } } });
  await db.user.deleteMany({ where: { id: { in: [userA, userB, admin] } } });
}
async function seed(campBOwner = userB) {
  await clear();
  seam.gate = null; seam.errors.length = 0; seam.mappingCreates = 0;
  await db.user.createMany({ data: [
    { id: userA, email: "shared-a@example.invalid", role: "CREATOR" }, { id: userB, email: "shared-b@example.invalid", role: "CREATOR" },
    { id: admin, email: "shared-admin@example.invalid", role: "BRAND", adminRole: "ADMIN", plan: "ADMIN" },
  ] });
  await db.campaign.createMany({ data: [
    { id: campA, userId: userA, name: "Higgsfield-shaped", fulfilment: "BOOSTED" }, { id: campB, userId: campBOwner, name: "Invo-shaped", fulfilment: "BOOSTED" },
  ] });
}
/** An account already adopted into a deal, shaped exactly like the sync's own import. */
async function adopt(mappingId: string, userId: string, campaignId: string, a: Acc, observedAt: Date) {
  const platform = a.platform.toUpperCase() as Platform;
  const connected = await db.connectedAccount.create({ data: { userId, campaignId, platform, platformUserId: `partner:swello:${a.id}`, username: a.username, accessToken: "", provider: "PARTNER", providerAccountId: String(a.id) } });
  return db.swelloAccountMapping.create({ data: { remoteAccountId: a.id, creatorMappingId: mappingId, connectedAccountId: connected.id, platform, schedulable: true, observedAt, facebookLinked: platform === "INSTAGRAM" ? false : null } });
}
/** An admin-set handle row, the shape auto-link adopts: `partner:<handle>`, no remote id. */
const legacyHandle = (userId: string, campaignId: string, platform: Platform, username: string) =>
  db.connectedAccount.create({ data: { userId, campaignId, platform, platformUserId: `partner:${username.trim().toLowerCase()}`, username, accessToken: "", provider: "PARTNER" } });
/** Wait until `n` backends in this database are blocked on a lock. */
async function lockWaiters(n: number) {
  for (let i = 0; i < 200; i++) {
    const [row] = await db.$queryRaw<{ c: number }[]>`SELECT count(*)::int AS c FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'`;
    if (row.c >= n) return;
    await new Promise(r => setTimeout(r, 10));
  }
  throw new Error(`no backend blocked on a lock (wanted ${n})`);
}

beforeAll(async () => { await db.$connect(); });
beforeEach(() => seed());
afterAll(async () => { await clear(); await Promise.all([db.$disconnect(), appDb.$disconnect()]); });

describe("one Swello creator backing several boosted deals (real Postgres)", () => {
  it("links one remote creator to two campaigns of two users", async () => {
    const a = await verify(campA, userA, X), b = await verify(campB, userB, X);
    expect(a.id).not.toBe(b.id);
    expect(await db.swelloCreatorMapping.findMany({ where: { remoteCreatorId: X }, orderBy: { campaignId: "asc" }, select: { campaignId: true, creatorUserId: true } }))
      .toEqual([{ campaignId: campA, creatorUserId: userA }, { campaignId: campB, creatorUserId: userB }]);
    expect((await verify(campB, userB, X)).id).toBe(b.id); // idempotent retry
  });

  it("a campaign already mapped to creator X refuses creator Y", async () => {
    await verify(campA, userA, X);
    await expect(verify(campA, userA, Y)).rejects.toMatchObject({ reason: "MAPPING_CONFLICT" });
  });

  it("a shared creator never imports an unmapped account, but still refreshes BOTH deals' adopted accounts", async () => {
    const a = await verify(campA, userA, X), b = await verify(campB, userB, X);
    const old = new Date("2026-10-01T00:00:00Z"), now = new Date("2026-10-05T00:00:00Z");
    const ownA = await adopt(a.id, userA, campA, KENT[0], old), ownB = await adopt(b.id, userB, campB, KENT[1], old);
    const result = await syncVerifiedSwelloAccounts(snapshot([{ id: X, accounts: KENT }]), now);
    // Each deal: its own account updated, the sibling's account refused, the unmapped youtube refused.
    expect(result.counts).toEqual({ updated: 2, identity_conflict: 2, shared_creator: 2 });
    expect(await db.connectedAccount.count({ where: { userId: { in: [userA, userB] } } })).toBe(2);
    expect(await db.swelloAccountMapping.findUnique({ where: { remoteAccountId: KENT[2].id } })).toBeNull();
    expect((await db.swelloAccountMapping.findUniqueOrThrow({ where: { id: ownA.id } })).observedAt).toEqual(now);
    expect((await db.swelloAccountMapping.findUniqueOrThrow({ where: { id: ownB.id } })).observedAt).toEqual(now);
  });

  it("a creator backing one deal still imports into an empty slot (regression guard)", async () => {
    await verify(campA, userA, X);
    // Handle rows elsewhere that do NOT name this account: other username, or other platform.
    await legacyHandle(userB, campB, "YOUTUBE", "someoneelse");
    await legacyHandle(userB, campB, "TIKTOK", "investingwithkent007");
    const result = await syncVerifiedSwelloAccounts(snapshot([{ id: X, accounts: [KENT[2]] }]));
    expect(result.counts).toEqual({ created: 1 });
    expect(await db.connectedAccount.findFirst({ where: { campaignId: campA, platformUserId: `partner:swello:${KENT[2].id}` } })).not.toBeNull();
  });

  it("an account another deal holds as an admin-set handle is never imported, even while that deal's link is deferred", async () => {
    // Verifier repro (crosstenant.ts): creator X has tiktok kenta + instagram kentb.
    const remote = snapshot([{ id: X, accounts: [{ id: 987811, platform: "tiktok", username: "kenta" }, { id: 987812, platform: "instagram", username: "kentb" }] }]);
    const la = await legacyHandle(userA, campA, "TIKTOK", "kenta");
    await db.adminAccountConnection.create({ data: { connectedAccountId: la.id, campaignId: campA, creatorUserId: userA, connectedByAdminId: admin } });
    const lb = await legacyHandle(userB, campB, "INSTAGRAM", "@KentB "); // no attach record: B's link defers
    const info = vi.spyOn(console, "info").mockImplementation(() => {}), warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const tick1 = await runSwelloAutoLink(remote);
    expect(tick1.linked.map(l => l.campaignId)).toEqual([campA]);
    expect(tick1.refused).toEqual([{ campaignId: campB, refusal: "no_admin_attach_record" }]);
    const t1 = new Date(Date.now() + 60_000);
    const sync1 = await syncVerifiedSwelloAccounts(remote, t1);
    expect(sync1.counts).toEqual({ updated: 1, claimed_elsewhere: 1 });
    expect(await db.connectedAccount.findMany({ where: { campaignId: campA }, select: { platform: true, platformUserId: true } }))
      .toEqual([{ platform: "TIKTOK", platformUserId: "partner:swello:987811" }]);
    expect((await db.swelloAccountMapping.findUniqueOrThrow({ where: { remoteAccountId: 987811 } })).observedAt).toEqual(t1); // A still refreshes

    // Next tick B has its attach record: B links with kentb.
    await db.adminAccountConnection.create({ data: { connectedAccountId: lb.id, campaignId: campB, creatorUserId: userB, connectedByAdminId: admin } });
    const tick2 = await runSwelloAutoLink(remote);
    expect(tick2.refused).toEqual([]);
    expect(tick2.linked).toEqual([{ campaignId: campB, remoteCreatorId: X, connectedAccountIds: [lb.id] }]);
    await syncVerifiedSwelloAccounts(remote, new Date(Date.now() + 120_000));
    expect(await db.connectedAccount.findUniqueOrThrow({ where: { id: lb.id } })).toMatchObject({ campaignId: campB, platformUserId: "partner:swello:987812" });
    expect(await db.connectedAccount.count({ where: { campaignId: campA, platform: "INSTAGRAM" } })).toBe(0);
    info.mockRestore(); warn.mockRestore();
  });

  it("interleave (i): B links while A is paused before its mapping lock -> A retries, sees B, imports nothing", async () => {
    await verify(campA, userA, X);
    const gate = arm(MAPPING_ROW_LOCK, "before");
    const sync = syncVerifiedSwelloAccounts(snapshot([{ id: X, accounts: [KENT[2]] }]));
    await gate.reached;                       // A holds User A + Campaign A, not yet mapping A
    await verify(campB, userB, X);            // B commits while A is paused
    seam.ops.length = 0;
    gate.release();
    const result = await sync;
    expect(result.counts).toEqual({ shared_creator: 1 });
    expect(await db.connectedAccount.count({ where: { campaignId: campA, provider: "PARTNER" } })).toBe(0);
    // A's first attempt read its stale snapshot (no sibling) and imported; Serializable
    // aborted it at COMMIT (P2034, raised by $transaction, outside the query hook),
    // and the retry saw B. Exactly one import statement ran, and none committed.
    expect(seam.ops.filter(o => o === "ConnectedAccount.create")).toHaveLength(1);
  });

  it("interleave (ii): A holds its mapping lock -> B blocks until A's import commits, then links", async () => {
    await verify(campA, userA, X);
    const gate = arm(MAPPING_ROW_LOCK, "after");
    const sync = syncVerifiedSwelloAccounts(snapshot([{ id: X, accounts: [KENT[2]] }]));
    await gate.reached;                       // A holds mapping A
    let bDone = false;
    const linkB = verify(campB, userB, X).finally(() => { bDone = true; });
    await lockWaiters(1);                     // B is blocked on a lock A holds
    expect(bDone).toBe(false);
    gate.release();
    expect((await sync).counts).toEqual({ created: 1 }); // A imported before B existed
    const b = await linkB;
    const imported = await db.connectedAccount.findFirstOrThrow({ where: { campaignId: campA, provider: "PARTNER" } });
    expect(b.createdAt.getTime()).toBeGreaterThanOrEqual(imported.createdAt.getTime());
    // From now on neither deal imports: A refreshes its own, B refuses A's, both refuse the new one.
    expect((await syncVerifiedSwelloAccounts(snapshot([{ id: X, accounts: [KENT[2], KENT[0]] }]))).counts).toEqual({ updated: 1, identity_conflict: 1, shared_creator: 2 });
  });

  it("same user owning both deals: verify waits behind the sync's User lock, no deadlock", async () => {
    await seed(userA);                        // campaign B is ALSO user A's
    await verify(campA, userA, X);
    seam.errors.length = 0; seam.mappingCreates = 0;
    const gate = arm(MAPPING_ROW_LOCK, "after");
    const sync = syncVerifiedSwelloAccounts(snapshot([{ id: X, accounts: [KENT[2]] }]));
    await gate.reached;
    const linkB = verify(campB, userA, X);
    await lockWaiters(1);
    gate.release();
    await Promise.all([sync, linkB]);
    expect(seam.errors.filter(e => /deadlock|40P01/i.test(e))).toEqual([]);
    expect(seam.mappingCreates).toBe(1);      // B's insert ran once: no deadlock retry
    expect(await db.swelloCreatorMapping.count({ where: { remoteCreatorId: X } })).toBe(2);
  });
});
