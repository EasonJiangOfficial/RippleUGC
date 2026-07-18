/**
 * LOCAL-DOCKER-ONLY proof for the brand-approval-carry backfill migration
 * (prisma/migrations/20260718010000_brand_approval_carry_backfill, task #53).
 *
 * NOT a vitest suite and NOT wired into CI — this is a one-shot proof script
 * the build ran once against the disposable docker-compose Postgres to show
 * the migration's exact WHERE/JOIN logic produces the expected outcomes on
 * PRODUCTION-SHAPED pre-fix data. It reuses integration/db.ts's
 * `resolveTestDatabaseUrl` / `assertSafeTestDatabaseUrl` fail-closed guard so
 * it can never accidentally run against a real database.
 *
 * PROD-SHAPED SEED (codex delta-gate P1, 2026-07-18): the OLD join writers
 * never set postIntervalMin on a replica, so every real pre-fix brand replica
 * holds the NON-NULL schema DB default 120 — NOT null. The main brand-replica
 * scenario therefore seeds postIntervalMin=120 (default) with a master of 90
 * and expects 90 after the migration. A separate null-replica case proves the
 * IS NULL branch still carries. The admin-customized cases (non-120 value, or
 * a null master) prove deliberate overrides survive.
 *
 * Usage (from repo root, docker-compose Postgres already up on 5433):
 *   1. npm run test:integration:pg:up
 *   2. Deploy every migration EXCEPT the new backfill one (temporarily move
 *      its directory out of prisma/migrations/), so the seeded rows below are
 *      genuinely "pre-fix-shaped" when the migration runs:
 *        mv prisma/migrations/20260718010000_brand_approval_carry_backfill /tmp/
 *        DATABASE_URL=postgresql://postgres:postgres@localhost:5433/ripple_integration_test \
 *          DIRECT_URL=postgresql://postgres:postgres@localhost:5433/ripple_integration_test \
 *          npx prisma migrate deploy
 *        mv /tmp/20260718010000_brand_approval_carry_backfill prisma/migrations/
 *   3. DATABASE_URL=postgresql://postgres:postgres@localhost:5433/ripple_integration_test \
 *        npx tsx scripts/backfill-brand-approval-carry-proof.ts seed
 *   4. DATABASE_URL=postgresql://postgres:postgres@localhost:5433/ripple_integration_test \
 *        DIRECT_URL=postgresql://postgres:postgres@localhost:5433/ripple_integration_test \
 *        npx prisma migrate deploy
 *   5. DATABASE_URL=postgresql://postgres:postgres@localhost:5433/ripple_integration_test \
 *        npx tsx scripts/backfill-brand-approval-carry-proof.ts verify
 *   6. npm run test:integration:pg:down
 */
import { resolveTestDatabaseUrl } from "@/integration/db";
import { PrismaClient } from "@prisma/client";

function client(): PrismaClient {
  return new PrismaClient({
    datasources: { db: { url: resolveTestDatabaseUrl() } },
    log: ["error"],
  });
}

const BRAND_USER_ID = "proof-brand-user";
const COMMUNITY_USER_ID = "proof-community-user";
const CREATOR_USER_ID = "proof-creator-user";

async function seed(): Promise<void> {
  const prisma = client();
  try {
    // Clean slate for a re-run.
    await prisma.$executeRawUnsafe(
      `DELETE FROM "Campaign" WHERE id LIKE 'proof-%'`,
    );
    await prisma.$executeRawUnsafe(
      `DELETE FROM "User" WHERE id LIKE 'proof-%'`,
    );

    await prisma.user.create({
      data: {
        id: BRAND_USER_ID,
        email: "proof-brand@example.test",
        role: "BRAND",
        orgType: "BRAND",
      },
    });
    await prisma.user.create({
      data: {
        id: COMMUNITY_USER_ID,
        email: "proof-community@example.test",
        role: "BRAND",
        orgType: "COMMUNITY",
      },
    });
    await prisma.user.create({
      data: {
        id: CREATOR_USER_ID,
        email: "proof-creator@example.test",
        role: "CREATOR",
      },
    });

    // ── Master rows ──────────────────────────────────────────────────────
    // Brand master: requireApproval=true, approvalMode=ON_SITE, cadence=90.
    await prisma.campaign.create({
      data: {
        id: "proof-brand-master",
        userId: BRAND_USER_ID,
        brandId: BRAND_USER_ID,
        isMaster: true,
        name: "Proof Brand Master",
        requireApproval: true,
        approvalMode: "ON_SITE",
        postIntervalMin: 90,
      },
    });
    // Brand master with NO cadence set (postIntervalMin explicitly NULL) —
    // used by the "admin-customized replica survives under null master" case.
    await prisma.campaign.create({
      data: {
        id: "proof-brand-master-nocadence",
        userId: BRAND_USER_ID,
        brandId: BRAND_USER_ID,
        isMaster: true,
        name: "Proof Brand Master No Cadence",
        requireApproval: true,
        approvalMode: "DISCORD",
        postIntervalMin: null,
      },
    });
    // Standalone master (brandId null) — must NEVER be touched.
    await prisma.campaign.create({
      data: {
        id: "proof-standalone-master",
        userId: CREATOR_USER_ID,
        brandId: null,
        isMaster: true,
        name: "Proof Standalone Master",
        requireApproval: true, // stale/irrelevant value on a standalone row
        approvalMode: "ON_SITE",
        postIntervalMin: 45,
      },
    });
    // COMMUNITY-org master — must NEVER be touched.
    await prisma.campaign.create({
      data: {
        id: "proof-community-master",
        userId: COMMUNITY_USER_ID,
        brandId: COMMUNITY_USER_ID,
        isMaster: true,
        name: "Proof Community Master",
        requireApproval: true,
        approvalMode: "SLACK",
        postIntervalMin: 30,
      },
    });

    // ── Pre-fix-shaped replica rows ──────────────────────────────────────
    // The OLD create-data omitted requireApproval/approvalMode/postIntervalMin,
    // so a pre-fix replica landed on the COLUMN DEFAULTS: requireApproval=false,
    // approvalMode="NONE", and postIntervalMin=120 (the DB default, NOT null).

    // (1) MAIN prod-shaped brand replica: postIntervalMin=120 (the default a
    //     real pre-fix row holds) under a master of 90 → expect 90 after.
    await prisma.campaign.create({
      data: {
        id: "proof-replica-brand-default120",
        userId: CREATOR_USER_ID,
        brandId: BRAND_USER_ID,
        masterCampaignId: "proof-brand-master",
        name: "Proof Replica Brand Default 120",
        requireApproval: false,
        approvalMode: "NONE",
        postIntervalMin: 120,
      },
    });
    // (2) Brand replica with an explicit NULL cadence (older/edge rows) →
    //     the IS NULL branch must still carry the master's 90.
    await prisma.campaign.create({
      data: {
        id: "proof-replica-brand-null",
        userId: CREATOR_USER_ID,
        brandId: BRAND_USER_ID,
        masterCampaignId: "proof-brand-master",
        name: "Proof Replica Brand Null",
        requireApproval: false,
        approvalMode: "NONE",
        postIntervalMin: null,
      },
    });
    // (3) Admin-customized brand replica: postIntervalMin=55 (a deliberate
    //     non-120, non-null override) under a master of 90 → cadence PRESERVED
    //     at 55; requireApproval/approvalMode still align to the master.
    await prisma.campaign.create({
      data: {
        id: "proof-replica-admin-55",
        userId: CREATOR_USER_ID,
        brandId: BRAND_USER_ID,
        masterCampaignId: "proof-brand-master",
        name: "Proof Replica Admin 55",
        requireApproval: false,
        approvalMode: "NONE",
        postIntervalMin: 55,
      },
    });
    // (4) Admin-customized brand replica under a NULL-cadence master:
    //     postIntervalMin=60 → PRESERVED at 60 (master has no cadence to carry);
    //     approval still aligns (true/DISCORD).
    await prisma.campaign.create({
      data: {
        id: "proof-replica-admin-master-null",
        userId: CREATOR_USER_ID,
        brandId: BRAND_USER_ID,
        masterCampaignId: "proof-brand-master-nocadence",
        name: "Proof Replica Admin Master Null",
        requireApproval: false,
        approvalMode: "NONE",
        postIntervalMin: 60,
      },
    });
    // (5) Standalone replica (master.brandId null) → NEVER touched. Seeded
    //     with the prod default 120 + master cadence 45; must stay 120/false/NONE.
    await prisma.campaign.create({
      data: {
        id: "proof-replica-standalone-unchanged",
        userId: CREATOR_USER_ID,
        brandId: null,
        masterCampaignId: "proof-standalone-master",
        name: "Proof Replica Standalone Unchanged",
        requireApproval: false,
        approvalMode: "NONE",
        postIntervalMin: 120,
      },
    });
    // (6) COMMUNITY-org replica → NEVER touched. Prod default 120 + master
    //     cadence 30; must stay 120/false/NONE.
    await prisma.campaign.create({
      data: {
        id: "proof-replica-community-unchanged",
        userId: CREATOR_USER_ID,
        brandId: COMMUNITY_USER_ID,
        masterCampaignId: "proof-community-master",
        name: "Proof Replica Community Unchanged",
        requireApproval: false,
        approvalMode: "NONE",
        postIntervalMin: 120,
      },
    });

    console.log("[seed] 4 masters + 3 users + 6 replicas created (prod-shaped).");
  } finally {
    await prisma.$disconnect();
  }
}

async function verify(): Promise<void> {
  const prisma = client();
  try {
    const rows = await prisma.campaign.findMany({
      where: { id: { in: [
        "proof-replica-brand-default120",
        "proof-replica-brand-null",
        "proof-replica-admin-55",
        "proof-replica-admin-master-null",
        "proof-replica-standalone-unchanged",
        "proof-replica-community-unchanged",
      ] } },
      select: {
        id: true,
        requireApproval: true,
        approvalMode: true,
        postIntervalMin: true,
      },
      orderBy: { id: "asc" },
    });

    console.log("[verify] resulting rows:");
    for (const r of rows) console.log("  ", JSON.stringify(r));

    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    const checks: Array<[string, boolean]> = [
      [
        "(1) MAIN prod-shaped: default-120 brand replica ALIGNED to master (true/ON_SITE/90)",
        byId["proof-replica-brand-default120"]?.requireApproval === true &&
          byId["proof-replica-brand-default120"]?.approvalMode === "ON_SITE" &&
          byId["proof-replica-brand-default120"]?.postIntervalMin === 90,
      ],
      [
        "(2) null-cadence brand replica ALIGNED to master (true/ON_SITE/90)",
        byId["proof-replica-brand-null"]?.requireApproval === true &&
          byId["proof-replica-brand-null"]?.approvalMode === "ON_SITE" &&
          byId["proof-replica-brand-null"]?.postIntervalMin === 90,
      ],
      [
        "(3) admin-customized non-120 (55): approval ALIGNED (true/ON_SITE) but cadence PRESERVED at 55",
        byId["proof-replica-admin-55"]?.requireApproval === true &&
          byId["proof-replica-admin-55"]?.approvalMode === "ON_SITE" &&
          byId["proof-replica-admin-55"]?.postIntervalMin === 55,
      ],
      [
        "(4) admin-customized under null master (60): approval ALIGNED (true/DISCORD) but cadence PRESERVED at 60",
        byId["proof-replica-admin-master-null"]?.requireApproval === true &&
          byId["proof-replica-admin-master-null"]?.approvalMode === "DISCORD" &&
          byId["proof-replica-admin-master-null"]?.postIntervalMin === 60,
      ],
      [
        "(5) standalone replica UNCHANGED (false/NONE/120)",
        byId["proof-replica-standalone-unchanged"]?.requireApproval === false &&
          byId["proof-replica-standalone-unchanged"]?.approvalMode === "NONE" &&
          byId["proof-replica-standalone-unchanged"]?.postIntervalMin === 120,
      ],
      [
        "(6) COMMUNITY-org replica UNCHANGED (false/NONE/120)",
        byId["proof-replica-community-unchanged"]?.requireApproval === false &&
          byId["proof-replica-community-unchanged"]?.approvalMode === "NONE" &&
          byId["proof-replica-community-unchanged"]?.postIntervalMin === 120,
      ],
    ];

    let allPass = true;
    for (const [label, pass] of checks) {
      console.log(`[verify] ${pass ? "PASS" : "FAIL"} — ${label}`);
      if (!pass) allPass = false;
    }
    if (!allPass) {
      console.error("[verify] FAILED — see above");
      process.exitCode = 1;
    } else {
      console.log("[verify] ALL 6 SCENARIOS PASSED");
    }
  } finally {
    await prisma.$disconnect();
  }
}

const mode = process.argv[2];
if (mode === "seed") {
  seed().catch((e) => {
    console.error(e);
    process.exit(1);
  });
} else if (mode === "verify") {
  verify().catch((e) => {
    console.error(e);
    process.exit(1);
  });
} else {
  console.error("Usage: tsx scripts/backfill-brand-approval-carry-proof.ts <seed|verify>");
  process.exit(1);
}
