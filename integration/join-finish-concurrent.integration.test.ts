import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { makeTestPrisma, truncate } from "./db";

/**
 * Proving test — the open-campaign FINISH commit under REAL concurrency
 * (Resolution B; brief tests (g) + (g2)).
 *
 * Exercises the ACTUAL production function lib/campaign/finish-join-campaign.ts
 * against a real Postgres 16, passing the test-bound client as its `db` so the
 * REAL per-creator advisory lock (pg_advisory_xact_lock), the in-tx re-validate
 * + cap check, the partial-unique claim, and the P2002 → idempotent recovery all
 * run for real — none of which the WHERE-ignoring unit mocks can prove.
 *
 * (g)  two concurrent finish-commits, SAME creator + SAME master → exactly ONE
 *      replica commits; the loser's create raises the real P2002 on the partial
 *      unique (userId, name) WHERE archivedAt IS NULL AND isMaster = false, rolls
 *      back, and recovers to an idempotent "already joined" pointing at the
 *      winner's row.
 * (g2) two concurrent finish-commits, SAME (FREE, cap 1) creator, DIFFERENT
 *      masters, zero OWN campaigns → BOTH succeed. This locks the owner invariant
 *      (2026-07-02, lib/plan.ts:212-216) under concurrency: joined replicas never
 *      count toward the cap, so even a cap-1 creator serialised through the SAME
 *      per-creator advisory lock can join two masters and neither cap check trips.
 *
 * The post-commit best-effort side effects (inspiration / niche) are mocked to
 * no-ops: they call the @/lib/prisma SINGLETON (not the injected test client),
 * are unrelated to the concurrency invariant under test, and would otherwise
 * touch an ambient DB. The advisory lock, transaction, and every row assertion
 * below run against the real test Postgres.
 */
vi.mock("@/lib/brand-inspiration", () => ({
  autoAddBrandCreatorsAsInspirationSources: vi.fn(async () => undefined),
  syncGroupInspirationForCreator: vi.fn(async () => undefined),
}));
vi.mock("@/lib/campaign/niche-stamp", () => ({
  stampCreatorNicheFromCampaign: vi.fn(async () => undefined),
}));

import { finishJoinOpenCampaign } from "@/lib/campaign/finish-join-campaign";
import { getActiveCampaignCount } from "@/lib/campaign-archive";
import { canCreateCampaign } from "@/lib/plan";

const prisma = makeTestPrisma();
const TABLES = ["BrandMembership", "Campaign", "User"] as const;

let seq = 0;
function uniq(): string {
  seq += 1;
  return `${Date.now().toString(36)}-${seq}-${Math.random().toString(36).slice(2, 8)}`;
}

/** A FREE creator (campaign cap = 1) with zero own campaigns. */
async function createCreator(): Promise<string> {
  const u = await prisma.user.create({
    data: { email: `creator-${uniq()}@integration.test`, role: "CREATOR", plan: "FREE" },
  });
  return u.id;
}

/** A STANDALONE, joinable master owned by a fresh admin user. */
async function createJoinableMaster(name: string): Promise<string> {
  const admin = await prisma.user.create({
    data: { email: `admin-${uniq()}@integration.test` },
  });
  const master = await prisma.campaign.create({
    data: {
      userId: admin.id,
      name,
      isMaster: true,
      isJoinable: true,
      brandId: null,
      paymentPerVideo: 10,
      defaultHashtags: "#program",
      dailyVideos: 2,
    },
  });
  return master.id;
}

/**
 * A creator who OWNS a standalone joinable master — the self-join subject (owner
 * report 2026-07-17). PRO (campaign cap 3). The cap no longer matters here: the
 * self-join replica never counts and the cap refuses only a row it counts
 * (lib/campaign/deal-cap-scope.ts, 2026-10-25), exactly as for any join.
 */
async function createOwnerWithJoinableMaster(
  name: string,
): Promise<{ ownerId: string; masterId: string }> {
  const owner = await prisma.user.create({
    data: { email: `owner-${uniq()}@integration.test`, role: "CREATOR", plan: "PRO" },
  });
  const master = await prisma.campaign.create({
    data: {
      userId: owner.id,
      name,
      isMaster: true,
      isJoinable: true,
      brandId: null,
      paymentPerVideo: 10,
      defaultHashtags: "#program",
      dailyVideos: 2,
    },
  });
  return { ownerId: owner.id, masterId: master.id };
}

async function ownReplicaCount(creatorId: string): Promise<number> {
  return prisma.campaign.count({
    where: { userId: creatorId, masterCampaignId: { not: null }, archivedAt: null },
  });
}

describe("finish-join concurrency (real Postgres)", () => {
  beforeAll(async () => {
    // The harness bootstraps the schema with `prisma db push`, which materializes
    // ONLY schema.prisma — and the (userId, name) active-name uniqueness is a
    // PARTIAL unique index Prisma cannot express, so it lives in a raw-SQL
    // migration (20260703120000_campaign_master_name_exemption) that db push does
    // NOT apply. Recreate the EXACT production index here so the claim mechanism
    // this feature relies on is actually present under test.
    await prisma.$executeRawUnsafe(
      `CREATE UNIQUE INDEX IF NOT EXISTS "Campaign_userId_name_active_key" ` +
        `ON "Campaign" ("userId", "name") ` +
        `WHERE "archivedAt" IS NULL AND "isMaster" = false`,
    );
    await truncate(prisma, TABLES);
  });
  afterAll(async () => {
    await truncate(prisma, TABLES);
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await truncate(prisma, TABLES);
  });

  it("(g) two concurrent commits, same creator + same master → exactly ONE replica, second is idempotent", async () => {
    const creatorId = await createCreator();
    const masterId = await createJoinableMaster("Open Program G");

    const [r1, r2] = await Promise.all([
      finishJoinOpenCampaign({ creatorId, masterCampaignId: masterId }, prisma),
      finishJoinOpenCampaign({ creatorId, masterCampaignId: masterId }, prisma),
    ]);

    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    if (!r1.ok || !r2.ok) return;

    // Exactly one 'created' and one 'already-joined' (order is nondeterministic).
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual(["already-joined", "created"]);
    // Both hand back the SAME winning replica id.
    expect(r1.campaign.id).toBe(r2.campaign.id);

    // The DB holds EXACTLY ONE replica of this master for this creator.
    const replicas = await prisma.campaign.findMany({
      where: { userId: creatorId, masterCampaignId: masterId, archivedAt: null },
    });
    expect(replicas).toHaveLength(1);
    expect(replicas[0].id).toBe(r1.campaign.id);
    expect(replicas[0].name).toBe("Open Program G");
  });

  it("(g2) two concurrent commits, same FREE (cap 1) creator, DIFFERENT masters → BOTH succeed (replicas don't count)", async () => {
    const creatorId = await createCreator();
    const masterA = await createJoinableMaster("Program A");
    const masterB = await createJoinableMaster("Program B");

    const [rA, rB] = await Promise.all([
      finishJoinOpenCampaign({ creatorId, masterCampaignId: masterA }, prisma),
      finishJoinOpenCampaign({ creatorId, masterCampaignId: masterB }, prisma),
    ]);

    expect(rA.ok).toBe(true);
    expect(rB.ok).toBe(true);
    if (!rA.ok || !rB.ok) return;
    // Both are fresh creates — neither cap check tripped, despite FREE cap = 1,
    // because joined replicas never count toward the own-campaigns cap.
    expect(rA.status).toBe("created");
    expect(rB.status).toBe("created");
    expect(rA.campaign.id).not.toBe(rB.campaign.id);

    // TWO distinct replicas exist for this cap-1 creator.
    expect(await ownReplicaCount(creatorId)).toBe(2);
    const names = (
      await prisma.campaign.findMany({
        where: { userId: creatorId, archivedAt: null },
        select: { name: true },
        orderBy: { name: "asc" },
      })
    ).map((c) => c.name);
    expect(names).toEqual(["Program A", "Program B"]);
  });

  it("CONTROL — a FREE creator AT the cap still JOINS, and their OWN next deal is still refused (proves the cap is live where it counts)", async () => {
    // ⬅️ Moved 2026-10-25 from "a FREE creator with an OWN campaign at cap is
    // REJECTED": the replica never counts, so the cap never refuses the join
    // (lib/campaign/deal-cap-scope.ts).
    const creatorId = await createCreator();
    // One OWN (masterCampaignId null) active campaign → at the FREE cap of 1.
    await prisma.campaign.create({
      data: { userId: creatorId, name: "My Own Thing" },
    });
    const masterId = await createJoinableMaster("Open Program C");

    const r = await finishJoinOpenCampaign(
      { creatorId, masterCampaignId: masterId },
      prisma,
    );

    expect(r.ok).toBe(true);
    if (r.ok) expect(r.status).toBe("created");
    expect(await ownReplicaCount(creatorId)).toBe(1);
    // The count the cap reads is still 1 (the replica is not in it), and the
    // creator's own next deal is still refused.
    expect(await getActiveCampaignCount(creatorId, prisma)).toBe(1);
    const own = await canCreateCampaign(creatorId, prisma);
    expect(own.allowed).toBe(false);
  });

  // ─── HIGH fix (join-finish-r2): same-name collision that is NOT a replica of
  //     the master being joined must NOT be mis-returned as "already-joined". The
  //     old name-only P2002 recovery would create → P2002 → return the unrelated
  //     row as a false success. These two prove the fix against real Postgres.
  it("(h1-real) an OWN standalone same-name campaign is LINKED into the master, never a false 'already-joined' or a duplicate", async () => {
    const creatorId = await createCreator();
    // The creator's own standalone campaign, SAME name as the master they join.
    const own = await prisma.campaign.create({
      data: { userId: creatorId, name: "Collide Run" },
    });
    const masterId = await createJoinableMaster("Collide Run");

    const r = await finishJoinOpenCampaign(
      { creatorId, masterCampaignId: masterId },
      prisma,
    );

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // Legacy semantics: an eligible same-name row is LINKED in place — NOT a
    // false "already-joined", NOT a fresh duplicate replica.
    expect(r.status).toBe("linked");
    expect(r.campaign.id).toBe(own.id);

    // EXACTLY ONE active row for this name — the existing row re-pointed in place,
    // now carrying THIS master's id (link happened even though the cap-1 creator
    // was "at cap": a link runs no cap gate, mirroring legacy joinBrandCampaign).
    const rows = await prisma.campaign.findMany({
      where: { userId: creatorId, name: "Collide Run", archivedAt: null },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(own.id);
    expect(rows[0].masterCampaignId).toBe(masterId);
  });

  it("(h2-real) a same-name replica of a DIFFERENT master → NAME_CONFLICT, never a false success or a second replica", async () => {
    const creatorId = await createCreator();
    const masterA = await createJoinableMaster("Shared Name");
    // First join master A → creates the replica "Shared Name" grouped under A.
    const first = await finishJoinOpenCampaign(
      { creatorId, masterCampaignId: masterA },
      prisma,
    );
    expect(first.ok).toBe(true);
    if (first.ok) expect(first.status).toBe("created");

    // A DIFFERENT master with the SAME name — joining it must NOT silently
    // re-point the replica of A, and must NEVER report already-joined.
    const masterB = await createJoinableMaster("Shared Name");
    const r = await finishJoinOpenCampaign(
      { creatorId, masterCampaignId: masterB },
      prisma,
    );

    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("NAME_CONFLICT");

    // The one replica still belongs to master A — no second replica, no re-point.
    const rows = await prisma.campaign.findMany({
      where: { userId: creatorId, name: "Shared Name", archivedAt: null },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].masterCampaignId).toBe(masterA);
  });

  // ─── R2 #1 (dup-replica): the masterCampaignId-FIRST idempotency lookup must
  //     catch a prior replica REGARDLESS of a re-edited name. Two sequential
  //     finishes of the SAME master under DIFFERENT edited names must leave
  //     EXACTLY ONE replica, the second returning already-joined — without a
  //     @@unique(userId, masterCampaignId), name-keyed idempotency would MISS the
  //     first replica and admit a second under the (userId, name) partial unique.
  it("(r2-1-real) two sequential finishes, same master, DIFFERENT edited names → exactly ONE replica + second is already-joined", async () => {
    const creatorId = await createCreator();
    // A standalone master → CASE B, so the joiner's edited name is authoritative.
    const masterId = await createJoinableMaster("Dup Program");

    const first = await finishJoinOpenCampaign(
      { creatorId, masterCampaignId: masterId, edits: { name: "Name Alpha" } },
      prisma,
    );
    const second = await finishJoinOpenCampaign(
      { creatorId, masterCampaignId: masterId, edits: { name: "Name Beta" } },
      prisma,
    );

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(first.status).toBe("created");
    // The second finish, under a DIFFERENT edited name, is idempotent — the
    // masterCampaignId lookup found the first replica regardless of its name.
    expect(second.status).toBe("already-joined");
    expect(second.campaign.id).toBe(first.campaign.id);

    // EXACTLY ONE active replica of this master — no duplicate under "Name Beta".
    const replicas = await prisma.campaign.findMany({
      where: { userId: creatorId, masterCampaignId: masterId, archivedAt: null },
    });
    expect(replicas).toHaveLength(1);
    expect(replicas[0].id).toBe(first.campaign.id);
    expect(replicas[0].name).toBe("Name Alpha"); // the FIRST finish's name stands
  });

  // ─── R2 #2 (master-guard): joining a master whose name collides with one of the
  //     creator's OWN active MASTER campaigns must NAME_CONFLICT, never link the
  //     master (which would assign it a foreign masterCampaignId and orphan its
  //     replicas). Masters are exempt from the active-name unique, so the collision
  //     is valid input the classification must reject.
  it("(r2-2-real) name collides with the creator's OWN master → NAME_CONFLICT and the master row is byte-unchanged", async () => {
    const creatorId = await createCreator();
    // The creator OWNS a standalone master with the colliding name.
    const ownMaster = await prisma.campaign.create({
      data: {
        userId: creatorId,
        name: "Guard Name",
        isMaster: true,
        isJoinable: false,
        brandId: null,
      },
    });
    // A DIFFERENT, joinable master (admin-owned) with the SAME name.
    const foreignMaster = await createJoinableMaster("Guard Name");

    const before = await prisma.campaign.findUniqueOrThrow({
      where: { id: ownMaster.id },
    });

    const r = await finishJoinOpenCampaign(
      { creatorId, masterCampaignId: foreignMaster },
      prisma,
    );

    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("NAME_CONFLICT");

    // The creator's own master is untouched — not linked, not re-pointed.
    const after = await prisma.campaign.findUniqueOrThrow({
      where: { id: ownMaster.id },
    });
    expect(after).toEqual(before);
    expect(after.masterCampaignId).toBeNull();
    expect(after.isMaster).toBe(true);

    // No replica of the foreign master was created for this creator either.
    const replicas = await prisma.campaign.findMany({
      where: { userId: creatorId, masterCampaignId: foreignMaster, archivedAt: null },
    });
    expect(replicas).toHaveLength(0);
  });

  // ─── SELF-JOIN (owner report 2026-07-17): a creator who OWNS an open/master
  //     campaign can run the join wizard and end with their OWN linked replica,
  //     exactly like any other creator. The master row must NEVER be absorbed or
  //     mutated. Proven against real Postgres so the partial-unique claim (master
  //     exempt via WHERE isMaster=false), the advisory lock, and the
  //     masterCampaignId idempotency all run for real.
  it("(self-real-1) OWNER self-joins their own standalone master → CREATES a replica (masterCampaignId set, isMaster false); the master row is byte-unchanged", async () => {
    const { ownerId, masterId } = await createOwnerWithJoinableMaster("Self Program");
    const before = await prisma.campaign.findUniqueOrThrow({ where: { id: masterId } });

    const r = await finishJoinOpenCampaign(
      { creatorId: ownerId, masterCampaignId: masterId },
      prisma,
    );

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.status).toBe("created");
    // A NEW replica row, distinct from the master, owned by the owner.
    expect(r.campaign.id).not.toBe(masterId);
    expect(r.campaign.userId).toBe(ownerId);
    expect(r.campaign.masterCampaignId).toBe(masterId);
    expect(r.campaign.isMaster).toBe(false);
    // A same-name replica is VALID — the master is exempt from the active-name
    // partial unique (WHERE isMaster = false), so the create is admitted.
    expect(r.campaign.name).toBe("Self Program");

    // The master itself is byte-identical — never absorbed, linked, or mutated.
    const after = await prisma.campaign.findUniqueOrThrow({ where: { id: masterId } });
    expect(after).toEqual(before);
    expect(after.isMaster).toBe(true);
    expect(after.masterCampaignId).toBeNull();

    // EXACTLY ONE replica of this master for the owner.
    const replicas = await prisma.campaign.findMany({
      where: { userId: ownerId, masterCampaignId: masterId, archivedAt: null },
    });
    expect(replicas).toHaveLength(1);
    expect(replicas[0].id).toBe(r.campaign.id);
  });

  it("(self-real-2) OWNER self-join with the wizard name edited to EQUAL the master's name → still CREATES (never NAME_CONFLICT); master + replica coexist, master untouched", async () => {
    const { ownerId, masterId } = await createOwnerWithJoinableMaster("Echo Name");
    const before = await prisma.campaign.findUniqueOrThrow({ where: { id: masterId } });

    const r = await finishJoinOpenCampaign(
      { creatorId: ownerId, masterCampaignId: masterId, edits: { name: "Echo Name" } },
      prisma,
    );

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.status).toBe("created");
    expect(r.campaign.name).toBe("Echo Name");
    expect(r.campaign.masterCampaignId).toBe(masterId);

    // Both rows coexist under the same (userId, name): the master (isMaster true,
    // exempt from the partial unique) and the replica (isMaster false).
    const rows = await prisma.campaign.findMany({
      where: { userId: ownerId, name: "Echo Name", archivedAt: null },
      orderBy: { isMaster: "asc" },
    });
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.isMaster)).toEqual([false, true]);
    // The master row is unchanged.
    const after = await prisma.campaign.findUniqueOrThrow({ where: { id: masterId } });
    expect(after).toEqual(before);
  });

  it("(self-real-3) concurrent DOUBLE self-join, same owner + same master → exactly ONE replica; the second is idempotent already-joined; master untouched", async () => {
    const { ownerId, masterId } = await createOwnerWithJoinableMaster("Race Program");

    const [r1, r2] = await Promise.all([
      finishJoinOpenCampaign({ creatorId: ownerId, masterCampaignId: masterId }, prisma),
      finishJoinOpenCampaign({ creatorId: ownerId, masterCampaignId: masterId }, prisma),
    ]);

    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    if (!r1.ok || !r2.ok) return;
    // Exactly one 'created' + one 'already-joined' (order nondeterministic).
    expect([r1.status, r2.status].sort()).toEqual(["already-joined", "created"]);
    expect(r1.campaign.id).toBe(r2.campaign.id);

    // The DB holds EXACTLY ONE replica of this master for the owner.
    const replicas = await prisma.campaign.findMany({
      where: { userId: ownerId, masterCampaignId: masterId, archivedAt: null },
    });
    expect(replicas).toHaveLength(1);
    expect(replicas[0].id).toBe(r1.campaign.id);
    // The master is still a pristine master.
    const master = await prisma.campaign.findUniqueOrThrow({ where: { id: masterId } });
    expect(master.isMaster).toBe(true);
    expect(master.masterCampaignId).toBeNull();
  });

  it("(self-real-4) second SEQUENTIAL self-join finish (even under a re-edited name) → already-joined; still exactly one replica", async () => {
    const { ownerId, masterId } = await createOwnerWithJoinableMaster("Twice Program");

    const first = await finishJoinOpenCampaign(
      { creatorId: ownerId, masterCampaignId: masterId },
      prisma,
    );
    const second = await finishJoinOpenCampaign(
      { creatorId: ownerId, masterCampaignId: masterId, edits: { name: "Renamed Second" } },
      prisma,
    );

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(first.status).toBe("created");
    // The masterCampaignId-first idempotency catches the prior replica regardless
    // of the second finish's DIFFERENT edited name.
    expect(second.status).toBe("already-joined");
    expect(second.campaign.id).toBe(first.campaign.id);

    const replicas = await prisma.campaign.findMany({
      where: { userId: ownerId, masterCampaignId: masterId, archivedAt: null },
    });
    expect(replicas).toHaveLength(1);
    expect(replicas[0].name).toBe("Twice Program"); // first finish's name stands
  });

  // ─── FIX 1 (Codex R2 #1): the self-join allowance is STANDALONE-ONLY. A creator-
  //     enabled BRAND owner self-joining its OWN org-root branded master
  //     (userId === brandId === owner) is REJECTED with OWN_CAMPAIGN — the replica
  //     would be userId === brandId → an org-root-shaped, unusable campaign. Proven
  //     against real Postgres: ZERO replica is written and the master is untouched.
  it("(self-real-5) BRANDED org-root master self-join (userId===brandId===owner) → OWN_CAMPAIGN, ZERO replica written, master byte-unchanged", async () => {
    // A dual-account BRAND owner (isCreatorEnabled) → creator-capable, so the flow
    // reaches step 2c (the OWN_CAMPAIGN guard) rather than short-circuiting NOT_CREATOR.
    const owner = await prisma.user.create({
      data: {
        email: `brandowner-${uniq()}@integration.test`,
        role: "BRAND",
        isCreatorEnabled: true,
        plan: "PRO",
      },
    });
    // Org-root branded master: userId === brandId === owner.id.
    const master = await prisma.campaign.create({
      data: {
        userId: owner.id,
        brandId: owner.id,
        name: "Org Root Program",
        isMaster: true,
        isJoinable: true,
        paymentPerVideo: 10,
        defaultHashtags: "#brand",
        dailyVideos: 2,
      },
    });
    const before = await prisma.campaign.findUniqueOrThrow({ where: { id: master.id } });

    const r = await finishJoinOpenCampaign(
      { creatorId: owner.id, masterCampaignId: master.id },
      prisma,
    );

    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("OWN_CAMPAIGN");

    // ZERO replica written for the owner (would have been the broken org-root shape).
    const replicas = await prisma.campaign.findMany({
      where: { userId: owner.id, masterCampaignId: master.id, archivedAt: null },
    });
    expect(replicas).toHaveLength(0);
    // Only the master row exists for this owner — nothing new was created.
    const all = await prisma.campaign.findMany({ where: { userId: owner.id } });
    expect(all).toHaveLength(1);
    // The master is byte-identical.
    const after = await prisma.campaign.findUniqueOrThrow({ where: { id: master.id } });
    expect(after).toEqual(before);
  });

  // ─── FIX 2 (Codex R2 #2): the same-name lookup EXCLUDES the target master by id
  //     (`id: { not: master.id }`) instead of an ordering-based post-filter. When
  //     the owner holds the target master AND a DIFFERENT active same-name master,
  //     the old orderBy tie made findFirst nondeterministic (create vs conflict by
  //     row order). Excluding the target by id makes it DETERMINISTIC: the OTHER
  //     master is always the returned conflict candidate → NAME_CONFLICT, never a
  //     silent duplicate replica. Proven against real Postgres.
  it("(self-real-6) owner holds the target master AND a DIFFERENT same-name master → DETERMINISTIC NAME_CONFLICT, ZERO replica, both masters unchanged", async () => {
    const owner = await prisma.user.create({
      data: { email: `owner-${uniq()}@integration.test`, role: "CREATOR", plan: "PRO" },
    });
    // The target (joinable) master the owner self-joins.
    const target = await prisma.campaign.create({
      data: {
        userId: owner.id,
        name: "Twin Masters",
        isMaster: true,
        isJoinable: true,
        brandId: null,
        paymentPerVideo: 10,
        defaultHashtags: "#program",
        dailyVideos: 2,
      },
    });
    // A DIFFERENT master the owner ALSO holds under the SAME name (masters are
    // exempt from the active-name partial unique, so two isMaster rows coexist).
    const other = await prisma.campaign.create({
      data: {
        userId: owner.id,
        name: "Twin Masters",
        isMaster: true,
        isJoinable: false,
        brandId: null,
      },
    });
    const targetBefore = await prisma.campaign.findUniqueOrThrow({ where: { id: target.id } });
    const otherBefore = await prisma.campaign.findUniqueOrThrow({ where: { id: other.id } });

    const r = await finishJoinOpenCampaign(
      { creatorId: owner.id, masterCampaignId: target.id },
      prisma,
    );

    // The target is excluded by id, so the OTHER master is the returned row →
    // deterministically a rename-first NAME_CONFLICT (never a coin-flip create).
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("NAME_CONFLICT");

    // No replica of the target was created — no silent duplicate under the tie.
    const replicas = await prisma.campaign.findMany({
      where: { userId: owner.id, masterCampaignId: target.id, archivedAt: null },
    });
    expect(replicas).toHaveLength(0);
    // Exactly the two original masters remain, both byte-unchanged.
    const rows = await prisma.campaign.findMany({
      where: { userId: owner.id, name: "Twin Masters", archivedAt: null },
    });
    expect(rows).toHaveLength(2);
    expect(await prisma.campaign.findUniqueOrThrow({ where: { id: target.id } })).toEqual(
      targetBefore,
    );
    expect(await prisma.campaign.findUniqueOrThrow({ where: { id: other.id } })).toEqual(
      otherBefore,
    );
  });
});
