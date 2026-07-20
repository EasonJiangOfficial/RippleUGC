import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTestPrisma, truncate } from "./db";

/**
 * Real-PG round-trip for the brand-approval-carry (task #53, owner
 * 2026-07-18). Reuses the CP-A harness pattern (integration/
 * join-finish-concurrent.integration.test.ts) — exercises the ACTUAL
 * finishJoinOpenCampaign against real Postgres so the `brand.orgType`
 * relation-select actually round-trips through a real query instead of a
 * WHERE-ignoring unit mock.
 *
 *   (pg-1) brand master (orgType BRAND, requireApproval/approvalMode/
 *          postIntervalMin set) → the replica's stored columns carry the
 *          exact values.
 *   (pg-2) standalone master (brandId null) → the replica keeps the column
 *          schema defaults (no carry).
 *
 * joinBrandCampaign (lib/campaign/join-campaign.ts) is DELIBERATELY not
 * exercised here: unlike finishJoinOpenCampaign it has no injectable Prisma
 * client — it always calls the `@/lib/prisma` singleton, which resolves its
 * connection from `process.env.DATABASE_URL` at import time. That env var
 * isn't set by this harness's globalSetup (only the migrate-deploy child
 * process gets it), so a real-PG run of joinBrandCampaign needs an external
 * `DATABASE_URL=...` on the `npx vitest run --config
 * vitest.integration.config.ts` command line — a pre-existing DI asymmetry
 * between the two join paths, not something this task introduces. See the
 * CONCERNS list in the task #53 PR description. Its carry logic IS proven —
 * by the mocked-Prisma unit suite (join-campaign-approval-carry.test.ts) and
 * the shared helper's pure-function tests (brand-approval-carry.test.ts).
 */
vi.mock("@/lib/brand-inspiration", () => ({
  autoAddBrandCreatorsAsInspirationSources: vi.fn(async () => undefined),
  syncGroupInspirationForCreator: vi.fn(async () => undefined),
}));
vi.mock("@/lib/campaign/niche-stamp", () => ({
  stampCreatorNicheFromCampaign: vi.fn(async () => undefined),
}));

import { finishJoinOpenCampaign } from "@/lib/campaign/finish-join-campaign";

const prisma = makeTestPrisma();
const TABLES = ["BrandMembership", "Campaign", "User"] as const;

let seq = 0;
function uniq(): string {
  seq += 1;
  return `${Date.now().toString(36)}-${seq}-${Math.random().toString(36).slice(2, 8)}`;
}

describe("brand-approval-carry (real Postgres)", () => {
  beforeAll(async () => {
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

  it("(pg-1) brand master with approval + cadence set → the FINISH replica's stored columns carry the exact values", async () => {
    const brand = await prisma.user.create({
      data: { email: `brand-${uniq()}@integration.test`, role: "BRAND", orgType: "BRAND" },
    });
    const creator = await prisma.user.create({
      data: { email: `creator-${uniq()}@integration.test`, role: "CREATOR", plan: "PRO" },
    });
    const master = await prisma.campaign.create({
      data: {
        userId: brand.id,
        brandId: brand.id,
        name: `Real PG Brand Master ${uniq()}`,
        isMaster: true,
        isJoinable: true,
        paymentPerVideo: 10,
        requireApproval: true,
        approvalMode: "ON_SITE",
        postIntervalMin: 77,
      },
    });

    const r = await finishJoinOpenCampaign(
      { creatorId: creator.id, masterCampaignId: master.id },
      prisma,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.status).toBe("created");

    const stored = await prisma.campaign.findUniqueOrThrow({ where: { id: r.campaign.id } });
    expect(stored.requireApproval).toBe(true);
    expect(stored.approvalMode).toBe("ON_SITE");
    expect(stored.postIntervalMin).toBe(77);
  });

  it("(pg-2) standalone master (brandId null) → the FINISH replica keeps schema defaults (no carry)", async () => {
    const owner = await prisma.user.create({
      data: { email: `owner-${uniq()}@integration.test`, role: "CREATOR", plan: "PRO" },
    });
    const creator = await prisma.user.create({
      data: { email: `creator2-${uniq()}@integration.test`, role: "CREATOR", plan: "PRO" },
    });
    const master = await prisma.campaign.create({
      data: {
        userId: owner.id,
        brandId: null,
        name: `Real PG Standalone Master ${uniq()}`,
        isMaster: true,
        isJoinable: true,
        paymentPerVideo: 10,
        // Deliberately stale/irrelevant truthy values — must NEVER carry.
        requireApproval: true,
        approvalMode: "ON_SITE",
        postIntervalMin: 77,
      },
    });

    const r = await finishJoinOpenCampaign(
      { creatorId: creator.id, masterCampaignId: master.id },
      prisma,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.status).toBe("created");

    const stored = await prisma.campaign.findUniqueOrThrow({ where: { id: r.campaign.id } });
    // Schema defaults — no carry from the standalone master.
    expect(stored.requireApproval).toBe(false);
    expect(stored.approvalMode).toBe("NONE");
    expect(stored.postIntervalMin).toBe(120);
  });
});
