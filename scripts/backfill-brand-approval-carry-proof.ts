/**
 * LOCAL-DOCKER-ONLY proof for the brand-approval-carry backfill migration
 * (prisma/migrations/20260718010000_brand_approval_carry_backfill, task #53).
 *
 * NOT a vitest suite and NOT wired into CI — this is a one-shot proof script
 * the build ran once against the disposable docker-compose Postgres to show
 * the migration's exact WHERE/JOIN logic produces the four expected outcomes
 * on pre-fix-shaped data. It reuses integration/db.ts's `resolveTestDatabaseUrl`
 * / `assertSafeTestDatabaseUrl` fail-closed guard so it can never accidentally
 * run against a real database.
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
    // used by the "admin-customized replica survives" case.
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

    // ── Pre-fix-shaped replica rows (as the old create-data omitting the
    //    three fields would have produced: requireApproval=false [default],
    //    approvalMode="NONE" [default], postIntervalMin=NULL to exercise the
    //    IS NULL branch) ──────────────────────────────────────────────────
    await prisma.campaign.create({
      data: {
        id: "proof-replica-brand-changed",
        userId: CREATOR_USER_ID,
        brandId: BRAND_USER_ID,
        masterCampaignId: "proof-brand-master",
        name: "Proof Replica Brand Changed",
        requireApproval: false,
        approvalMode: "NONE",
        postIntervalMin: null,
      },
    });
    await prisma.campaign.create({
      data: {
        id: "proof-replica-standalone-unchanged",
        userId: CREATOR_USER_ID,
        brandId: null,
        masterCampaignId: "proof-standalone-master",
        name: "Proof Replica Standalone Unchanged",
        requireApproval: false,
        approvalMode: "NONE",
        postIntervalMin: null,
      },
    });
    await prisma.campaign.create({
      data: {
        id: "proof-replica-community-unchanged",
        userId: CREATOR_USER_ID,
        brandId: COMMUNITY_USER_ID,
        masterCampaignId: "proof-community-master",
        name: "Proof Replica Community Unchanged",
        requireApproval: false,
        approvalMode: "NONE",
        postIntervalMin: null,
      },
    });
    // Admin-customized replica: postIntervalMin already set to 60 by an
    // admin PATCH; its master has NO cadence (null) — must be PRESERVED.
    await prisma.campaign.create({
      data: {
        id: "proof-replica-admin-customized",
        userId: CREATOR_USER_ID,
        brandId: BRAND_USER_ID,
        masterCampaignId: "proof-brand-master-nocadence",
        name: "Proof Replica Admin Customized",
        requireApproval: false,
        approvalMode: "NONE",
        postIntervalMin: 60,
      },
    });

    console.log("[seed] 4 masters + 5 users(2 org+1 creator) + 4 replicas created.");
  } finally {
    await prisma.$disconnect();
  }
}

async function verify(): Promise<void> {
  const prisma = client();
  try {
    const rows = await prisma.campaign.findMany({
      where: { id: { in: [
        "proof-replica-brand-changed",
        "proof-replica-standalone-unchanged",
        "proof-replica-community-unchanged",
        "proof-replica-admin-customized",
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
        "brand replica CHANGED (requireApproval=true, approvalMode=ON_SITE, postIntervalMin=90)",
        byId["proof-replica-brand-changed"]?.requireApproval === true &&
          byId["proof-replica-brand-changed"]?.approvalMode === "ON_SITE" &&
          byId["proof-replica-brand-changed"]?.postIntervalMin === 90,
      ],
      [
        "standalone replica UNCHANGED (requireApproval=false, approvalMode=NONE, postIntervalMin=null)",
        byId["proof-replica-standalone-unchanged"]?.requireApproval === false &&
          byId["proof-replica-standalone-unchanged"]?.approvalMode === "NONE" &&
          byId["proof-replica-standalone-unchanged"]?.postIntervalMin === null,
      ],
      [
        "COMMUNITY-org replica UNCHANGED (requireApproval=false, approvalMode=NONE, postIntervalMin=null)",
        byId["proof-replica-community-unchanged"]?.requireApproval === false &&
          byId["proof-replica-community-unchanged"]?.approvalMode === "NONE" &&
          byId["proof-replica-community-unchanged"]?.postIntervalMin === null,
      ],
      [
        "admin-customized replica: approval ALIGNED (true/DISCORD) but postIntervalMin PRESERVED at 60 (master's is null)",
        byId["proof-replica-admin-customized"]?.requireApproval === true &&
          byId["proof-replica-admin-customized"]?.approvalMode === "DISCORD" &&
          byId["proof-replica-admin-customized"]?.postIntervalMin === 60,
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
      console.log("[verify] ALL 4 SCENARIOS PASSED");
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
