/**
 * LOCAL-DOCKER-ONLY proof for the dual-account permanent-MAX backfill migration
 * (prisma/migrations/20260720154500_dual_account_max_backfill).
 *
 * NOT a vitest suite and NOT wired into CI — this is a one-shot proof script the
 * build runs once against the disposable docker-compose Postgres to show the
 * migration's exact WHERE logic produces the expected outcomes on production-
 * shaped rows. It reuses integration/db.ts's `resolveTestDatabaseUrl` /
 * `assertSafeTestDatabaseUrl` fail-closed guard so it can never accidentally run
 * against a real database.
 *
 * PROVES (owner directive):
 *   (1) qualifying MANAGER staff dual account (FREE, no sub)  → placed on MAX,
 *   (2) qualifying OWNER staff dual account (FREE, no sub)    → placed on MAX,
 *   (3) org OWNER (role BRAND, brand org, FREE, no sub)       → placed on MAX,
 *   (4) community OWNER (role BRAND, COMMUNITY org, FREE)     → placed on MAX,
 *   (5) VA-only staff dual account (FREE, no sub)             → UNTOUCHED (FREE),
 *   (6) EDITOR-only staff dual account (FREE, no sub)         → UNTOUCHED (FREE),
 *   (7) real sub_ payer (owner, FREE, sub_… )                 → UNTOUCHED (guard),
 *   (8) real sub_ PRO payer (owner, PRO, sub_…)               → UNTOUCHED (plan),
 *   (9) already-MAX dual account (owner, MAX)                 → UNTOUCHED (plan),
 *  (10) non-creator FREE owner (isCreatorEnabled=false)       → UNTOUCHED (flag).
 *
 * Usage (from repo root, docker-compose Postgres already up on 5433):
 *   1. npm run test:integration:pg:up
 *   2. Deploy every migration EXCEPT the new backfill one (temporarily move its
 *      directory out of prisma/migrations/), so the seeded rows are genuinely
 *      "pre-fix-shaped" when the migration runs:
 *        mv prisma/migrations/20260720154500_dual_account_max_backfill /tmp/
 *        DATABASE_URL=postgresql://postgres:postgres@localhost:5433/ripple_integration_test \
 *          DIRECT_URL=postgresql://postgres:postgres@localhost:5433/ripple_integration_test \
 *          npx prisma migrate deploy
 *        mv /tmp/20260720154500_dual_account_max_backfill prisma/migrations/
 *   3. DATABASE_URL=postgresql://postgres:postgres@localhost:5433/ripple_integration_test \
 *        npx tsx scripts/backfill-dual-account-max-proof.ts seed
 *   4. DATABASE_URL=postgresql://postgres:postgres@localhost:5433/ripple_integration_test \
 *        DIRECT_URL=postgresql://postgres:postgres@localhost:5433/ripple_integration_test \
 *        npx prisma migrate deploy
 *   5. DATABASE_URL=postgresql://postgres:postgres@localhost:5433/ripple_integration_test \
 *        npx tsx scripts/backfill-dual-account-max-proof.ts verify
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

const SENTINEL = "dual-account-max";

// The org rows staff memberships attach to (a BRAND-role User = the brand org).
const BRAND_ORG_ID = "proof-dm-brand-org";
const COMMUNITY_ORG_ID = "proof-dm-community-org";

// Subjects under test.
const MANAGER_STAFF = "proof-dm-manager-staff";
const OWNER_STAFF = "proof-dm-owner-staff";
const BRAND_OWNER = "proof-dm-brand-owner";
const COMMUNITY_OWNER = "proof-dm-community-owner";
const VA_STAFF = "proof-dm-va-staff";
const EDITOR_STAFF = "proof-dm-editor-staff";
const REAL_SUB_OWNER = "proof-dm-realsub-owner";
const PRO_PAYER = "proof-dm-pro-payer";
const ALREADY_MAX = "proof-dm-already-max";
const NON_CREATOR_OWNER = "proof-dm-non-creator-owner";

async function seed(): Promise<void> {
  const prisma = client();
  try {
    await prisma.$executeRawUnsafe(
      `DELETE FROM "BrandTeamMember" WHERE id LIKE 'proof-dm-%'`,
    );
    await prisma.$executeRawUnsafe(`DELETE FROM "User" WHERE id LIKE 'proof-dm-%'`);

    // ── Org rows the staff memberships point at ──────────────────────────
    await prisma.user.create({
      data: {
        id: BRAND_ORG_ID,
        email: "proof-dm-brand-org@example.test",
        role: "BRAND",
        orgType: "BRAND",
      },
    });
    await prisma.user.create({
      data: {
        id: COMMUNITY_ORG_ID,
        email: "proof-dm-community-org@example.test",
        role: "BRAND",
        orgType: "COMMUNITY",
      },
    });

    // (1) MANAGER staff dual account — FREE, no sub → EXPECT MAX + sentinel.
    await prisma.user.create({
      data: {
        id: MANAGER_STAFF,
        email: "proof-dm-manager@example.test",
        role: "CREATOR",
        plan: "FREE",
        isCreatorEnabled: true,
        stripeSubscriptionId: null,
        trialDecisionMade: false,
      },
    });
    await prisma.brandTeamMember.create({
      data: {
        id: "proof-dm-mem-manager",
        brandId: BRAND_ORG_ID,
        userId: MANAGER_STAFF,
        role: "MANAGER",
      },
    });

    // (2) OWNER staff seat (delegated OWNER on a brand org) — FREE → EXPECT MAX.
    await prisma.user.create({
      data: {
        id: OWNER_STAFF,
        email: "proof-dm-owner-staff@example.test",
        role: "CREATOR",
        plan: "FREE",
        isCreatorEnabled: true,
        trialDecisionMade: false,
      },
    });
    await prisma.brandTeamMember.create({
      data: {
        id: "proof-dm-mem-owner",
        brandId: BRAND_ORG_ID,
        userId: OWNER_STAFF,
        role: "OWNER",
      },
    });

    // (3) Org OWNER (role BRAND, brand org) — FREE → EXPECT MAX.
    await prisma.user.create({
      data: {
        id: BRAND_OWNER,
        email: "proof-dm-brand-owner@example.test",
        role: "BRAND",
        orgType: "BRAND",
        plan: "FREE",
        isCreatorEnabled: true,
        trialDecisionMade: false,
      },
    });

    // (4) Community OWNER (role BRAND, COMMUNITY org) — FREE → EXPECT MAX.
    await prisma.user.create({
      data: {
        id: COMMUNITY_OWNER,
        email: "proof-dm-community-owner@example.test",
        role: "BRAND",
        orgType: "COMMUNITY",
        plan: "FREE",
        isCreatorEnabled: true,
        trialDecisionMade: false,
      },
    });

    // (5) VA-only staff dual account — FREE → EXPECT UNTOUCHED.
    await prisma.user.create({
      data: {
        id: VA_STAFF,
        email: "proof-dm-va@example.test",
        role: "CREATOR",
        plan: "FREE",
        isCreatorEnabled: true,
        trialDecisionMade: false,
      },
    });
    await prisma.brandTeamMember.create({
      data: {
        id: "proof-dm-mem-va",
        brandId: BRAND_ORG_ID,
        userId: VA_STAFF,
        role: "VA",
      },
    });

    // (6) EDITOR-only staff dual account — FREE → EXPECT UNTOUCHED.
    await prisma.user.create({
      data: {
        id: EDITOR_STAFF,
        email: "proof-dm-editor@example.test",
        role: "CREATOR",
        plan: "FREE",
        isCreatorEnabled: true,
        trialDecisionMade: false,
      },
    });
    await prisma.brandTeamMember.create({
      data: {
        id: "proof-dm-mem-editor",
        brandId: BRAND_ORG_ID,
        userId: EDITOR_STAFF,
        role: "EDITOR",
      },
    });

    // (7) Real sub_ payer that WOULD otherwise qualify (owner, FREE) — the sub_
    //     guard must EXCLUDE it → EXPECT UNTOUCHED (plan FREE, sub preserved).
    await prisma.user.create({
      data: {
        id: REAL_SUB_OWNER,
        email: "proof-dm-realsub@example.test",
        role: "BRAND",
        orgType: "BRAND",
        plan: "FREE",
        isCreatorEnabled: true,
        stripeSubscriptionId: "sub_realStripe123",
        trialDecisionMade: false,
      },
    });

    // (8) Real PRO payer (owner, PRO, real sub) — plan!=FREE → EXPECT UNTOUCHED.
    await prisma.user.create({
      data: {
        id: PRO_PAYER,
        email: "proof-dm-pro@example.test",
        role: "BRAND",
        orgType: "BRAND",
        plan: "PRO",
        isCreatorEnabled: true,
        stripeSubscriptionId: "sub_proPayer456",
        trialDecisionMade: true,
      },
    });

    // (9) Already-MAX dual account (owner, MAX) — plan!=FREE → EXPECT UNTOUCHED.
    await prisma.user.create({
      data: {
        id: ALREADY_MAX,
        email: "proof-dm-alreadymax@example.test",
        role: "BRAND",
        orgType: "BRAND",
        plan: "MAX",
        isCreatorEnabled: true,
        stripeSubscriptionId: SENTINEL,
        trialDecisionMade: true,
      },
    });

    // (10) Non-creator FREE owner (isCreatorEnabled=false) — not a dual account
    //      → EXPECT UNTOUCHED (FREE).
    await prisma.user.create({
      data: {
        id: NON_CREATOR_OWNER,
        email: "proof-dm-noncreator@example.test",
        role: "BRAND",
        orgType: "BRAND",
        plan: "FREE",
        isCreatorEnabled: false,
        trialDecisionMade: false,
      },
    });

    console.log("[seed] 2 org rows + 10 subjects + 3 memberships created.");
  } finally {
    await prisma.$disconnect();
  }
}

async function verify(): Promise<void> {
  const prisma = client();
  try {
    const rows = await prisma.user.findMany({
      where: {
        id: {
          in: [
            MANAGER_STAFF,
            OWNER_STAFF,
            BRAND_OWNER,
            COMMUNITY_OWNER,
            VA_STAFF,
            EDITOR_STAFF,
            REAL_SUB_OWNER,
            PRO_PAYER,
            ALREADY_MAX,
            NON_CREATOR_OWNER,
          ],
        },
      },
      select: {
        id: true,
        plan: true,
        stripeSubscriptionId: true,
        trialDecisionMade: true,
        isCreatorEnabled: true,
      },
      orderBy: { id: "asc" },
    });

    console.log("[verify] resulting rows:");
    for (const r of rows) console.log("  ", JSON.stringify(r));

    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    const placed = (id: string): boolean =>
      byId[id]?.plan === "MAX" &&
      byId[id]?.stripeSubscriptionId === SENTINEL &&
      byId[id]?.trialDecisionMade === true;
    const untouchedFree = (id: string, sub: string | null): boolean =>
      byId[id]?.plan === "FREE" && byId[id]?.stripeSubscriptionId === sub;

    const checks: Array<[string, boolean]> = [
      ["(1) MANAGER staff dual account PLACED on MAX + sentinel", placed(MANAGER_STAFF)],
      ["(2) OWNER staff dual account PLACED on MAX + sentinel", placed(OWNER_STAFF)],
      ["(3) org OWNER (brand) PLACED on MAX + sentinel", placed(BRAND_OWNER)],
      ["(4) community OWNER PLACED on MAX + sentinel", placed(COMMUNITY_OWNER)],
      ["(5) VA-only staff UNTOUCHED (FREE, no sub)", untouchedFree(VA_STAFF, null)],
      ["(6) EDITOR-only staff UNTOUCHED (FREE, no sub)", untouchedFree(EDITOR_STAFF, null)],
      [
        "(7) real sub_ owner UNTOUCHED (FREE, sub_ preserved)",
        untouchedFree(REAL_SUB_OWNER, "sub_realStripe123"),
      ],
      [
        "(8) real PRO payer UNTOUCHED (plan PRO, sub_ preserved)",
        byId[PRO_PAYER]?.plan === "PRO" &&
          byId[PRO_PAYER]?.stripeSubscriptionId === "sub_proPayer456",
      ],
      [
        "(9) already-MAX dual account UNTOUCHED (MAX + sentinel)",
        byId[ALREADY_MAX]?.plan === "MAX" &&
          byId[ALREADY_MAX]?.stripeSubscriptionId === SENTINEL,
      ],
      [
        "(10) non-creator FREE owner UNTOUCHED (FREE, flag off)",
        untouchedFree(NON_CREATOR_OWNER, null) &&
          byId[NON_CREATOR_OWNER]?.isCreatorEnabled === false,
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
      console.log("[verify] ALL 10 SCENARIOS PASSED");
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
  console.error(
    "Usage: tsx scripts/backfill-dual-account-max-proof.ts <seed|verify>",
  );
  process.exit(1);
}
