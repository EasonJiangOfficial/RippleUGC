import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { getActiveCampaignCount, ownActiveCampaignWhere } from "@/lib/campaign-archive";
import { makeTestPrisma } from "./db";

const prisma = makeTestPrisma();
afterAll(async () => prisma.$disconnect());

it("Postgres counts personal and foreign brand deals, excluding programs and other users", async () => {
  const ownerId = randomUUID();
  const otherId = randomUUID();
  const communityId = randomUUID();
  const brandId = randomUUID();
  const rollback = new Error("roll back fixture");
  try {
    await prisma.$transaction(async (tx) => {
      await tx.user.createMany({ data: [
        { id: ownerId, email: `${ownerId}@example.invalid`, plan: "LITE", role: "CREATOR" },
        { id: otherId, email: `${otherId}@example.invalid`, role: "CREATOR" },
        { id: communityId, email: `${communityId}@example.invalid`, role: "BRAND", orgType: "COMMUNITY" },
        { id: brandId, email: `${brandId}@example.invalid`, role: "BRAND", orgType: "BRAND" },
      ] });
      await tx.campaign.createMany({ data: [
        ...Array.from({ length: 4 }, (_, i) => ({ id: `${ownerId}-${i}`, userId: ownerId, name: `Personal ${i}`, brandId: null })),
        { id: `${ownerId}-foreign-brand`, userId: ownerId, name: "Foreign brand", brandId },
        { id: `${ownerId}-community`, userId: ownerId, name: "Program", brandId: communityId },
        { id: `${ownerId}-master`, userId: ownerId, name: "Open master", isMaster: true, isJoinable: true },
        { id: `${ownerId}-root`, userId: ownerId, name: "Org root", brandId: ownerId },
        { id: `${ownerId}-joined`, userId: ownerId, name: "Joined", masterCampaignId: `${ownerId}-master` },
        { id: `${ownerId}-archived`, userId: ownerId, name: "Archived", archivedAt: new Date() },
        { id: `${otherId}-personal`, userId: otherId, name: "Other user" },
      ] });

      const oldCount = await tx.campaign.count({ where: {
        userId: ownerId, archivedAt: null, masterCampaignId: null,
        NOT: { OR: [
          { brand: { orgType: "COMMUNITY" } },
          { isMaster: true, isJoinable: true },
          { brandId: ownerId },
        ] },
      } });
      expect(oldCount).toBe(1); // The old predicate loses all four NULL-brand personal deals.
      expect(await tx.campaign.count({ where: {
        userId: ownerId, brandId: null, archivedAt: null, masterCampaignId: null,
        NOT: { OR: [
          { brand: { orgType: "COMMUNITY" } },
          { isMaster: true, isJoinable: true },
          { brandId: ownerId },
        ] },
      } })).toBe(0);
      const where = ownActiveCampaignWhere(ownerId);
      expect(await tx.campaign.count({ where: { ...where, brandId: null } })).toBe(4);
      expect(await getActiveCampaignCount(ownerId, tx as never)).toBe(5);
      const candidates = await tx.campaign.findMany({ where, select: { id: true } });
      expect(candidates.map((c) => c.id).sort()).toEqual([
        ...Array.from({ length: 4 }, (_, i) => `${ownerId}-${i}`),
        `${ownerId}-foreign-brand`,
      ]);
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  }
});
