/**
 * Convert a BRAND-role account into a metrics-only COMMUNITY org.
 *
 * A COMMUNITY is just a `User` with `role = BRAND` and `orgType = COMMUNITY`
 * (no parallel membership system — see docs/plans/community-feature.md). This
 * script flips that discriminator AND backfills a `BrandMembership` for every
 * creator who already has a `Campaign` under this brand, so the community
 * "members" set is complete on day one. Access is automatic (no per-creator
 * consent), so membership rows are the only thing that defines who a leader
 * can view.
 *
 * Idempotent: re-running is a no-op once the org is COMMUNITY and every
 * member row exists. DRY RUN by default — it prints exactly what WOULD change
 * and writes nothing. Pass `--apply` to commit the changes.
 *
 * Usage:
 *   # DRY RUN (default) — prints the plan, no writes
 *   npx dotenv -e .env.local -- npx tsx scripts/convert-brand-to-community.ts
 *
 *   # APPLY — flips orgType + upserts memberships in a single transaction
 *   npx dotenv -e .env.local -- npx tsx scripts/convert-brand-to-community.ts --apply
 *
 *   # Override the target brand id (defaults to the Creator Catalyst program)
 *   npx dotenv -e .env.local -- npx tsx scripts/convert-brand-to-community.ts --id=<userId>
 *
 *   # Required to run against anything that looks like prod (NEVER from a worktree)
 *   npx dotenv -e .env.local -- npx tsx scripts/convert-brand-to-community.ts --apply --i-understand-prod
 */
import { prisma } from "@/lib/prisma";

/** Default conversion target: the "Creator Catalyst UGC Program" brand. */
const DEFAULT_BRAND_ID = "cmq2rfc8i0002la04nfghbk8v";

/** Substrings that, if present in DATABASE_URL, flag a likely-prod database. */
const PROD_HOST_HINTS = ["supabase.co", "pooler.supabase.com", "neon.tech"];

interface CliArgs {
  brandId: string;
  apply: boolean;
  understandProd: boolean;
}

function parseArgs(argv: readonly string[]): CliArgs {
  const idArg = argv.find((a) => a.startsWith("--id="));
  return {
    brandId: idArg ? idArg.slice("--id=".length) : DEFAULT_BRAND_ID,
    apply: argv.includes("--apply"),
    understandProd: argv.includes("--i-understand-prod"),
  };
}

/**
 * Refuse to touch a database that looks like production unless the operator
 * explicitly opts in. NEVER run this against prod from a worktree.
 */
function assertNotProd(understandProd: boolean): void {
  const dbUrl = process.env.DATABASE_URL ?? "";
  const looksProd =
    process.env.NODE_ENV === "production" ||
    PROD_HOST_HINTS.some((hint) => dbUrl.includes(hint));

  if (looksProd && !understandProd) {
    console.error(
      "[convert-brand-to-community] refusing to run: this looks like a " +
        "production database (NODE_ENV=production or a prod host in " +
        "DATABASE_URL). Pass --i-understand-prod to override. NEVER do this " +
        "from a worktree.",
    );
    process.exit(1);
  }
}

async function main(): Promise<void> {
  const { brandId, apply, understandProd } = parseArgs(process.argv.slice(2));

  assertNotProd(understandProd);

  console.log(
    `[convert-brand-to-community] ${apply ? "APPLY" : "DRY RUN"} — target brand ${brandId}`,
  );

  // 1. Load + validate the target brand.
  const brand = await prisma.user.findUnique({
    where: { id: brandId },
    select: { id: true, email: true, role: true, orgType: true, brandName: true },
  });

  if (!brand) {
    console.error(`[convert-brand-to-community] no user with id: ${brandId}`);
    process.exit(1);
  }
  if (brand.role !== "BRAND") {
    console.error(
      `[convert-brand-to-community] user ${brandId} has role=${brand.role}, ` +
        "expected BRAND. Aborting.",
    );
    process.exit(1);
  }

  console.log(
    `  brand: ${brand.brandName ?? brand.email ?? brandId} ` +
      `(orgType ${brand.orgType} → COMMUNITY)`,
  );

  // 2. Find every creator with a campaign under this brand (distinct userId,
  //    excluding the brand's own user id).
  const campaigns = await prisma.campaign.findMany({
    where: { brandId, userId: { not: brandId } },
    select: { userId: true },
    distinct: ["userId"],
  });
  const creatorIds = campaigns.map((c) => c.userId);

  // 3. Determine which memberships are missing (idempotency).
  const existingMemberships = await prisma.brandMembership.findMany({
    where: { brandId, creatorId: { in: creatorIds } },
    select: { creatorId: true },
  });
  const existingSet = new Set(existingMemberships.map((m) => m.creatorId));
  const missingMembershipCreatorIds = creatorIds.filter(
    (id) => !existingSet.has(id),
  );

  console.log(`  creators with campaigns under this brand: ${creatorIds.length}`);
  console.log(`  memberships already present: ${existingSet.size}`);
  console.log(
    `  memberships to create: ${missingMembershipCreatorIds.length}`,
  );
  if (missingMembershipCreatorIds.length > 0) {
    for (const id of missingMembershipCreatorIds) {
      console.log(`    + BrandMembership(brandId=${brandId}, creatorId=${id})`);
    }
  }

  const alreadyCommunity = brand.orgType === "COMMUNITY";
  if (alreadyCommunity && missingMembershipCreatorIds.length === 0) {
    console.log(
      "[convert-brand-to-community] nothing to do — already COMMUNITY with " +
        "all memberships present.",
    );
    return;
  }

  if (!apply) {
    console.log(
      "\n[convert-brand-to-community] dry run — no changes made. " +
        "Re-run with --apply to commit.",
    );
    return;
  }

  // 4. Apply: flip orgType + upsert memberships in a single transaction.
  await prisma.$transaction([
    prisma.user.update({
      where: { id: brandId },
      data: { orgType: "COMMUNITY" },
    }),
    ...missingMembershipCreatorIds.map((creatorId) =>
      prisma.brandMembership.upsert({
        where: { brandId_creatorId: { brandId, creatorId } },
        update: {},
        create: { brandId, creatorId },
      }),
    ),
  ]);

  console.log(
    `[convert-brand-to-community] ✓ done — orgType=COMMUNITY, ` +
      `${missingMembershipCreatorIds.length} membership(s) created.`,
  );
  console.log(
    "Affected leader users must sign out and back in to refresh their " +
      "session JWT (orgType is baked into the token).",
  );
}

main()
  .catch((err: unknown) => {
    console.error("[convert-brand-to-community] failed:", err);
    process.exit(1);
  })
  .finally(() => {
    void prisma.$disconnect();
  });
