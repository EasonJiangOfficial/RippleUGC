/**
 * Tests for reconcileAllBrandInspirations — the daily drift-repair cron.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

interface CampaignRow {
  id: string;
  userId: string;
  brandId: string | null;
}
interface AccountRow {
  userId: string;
  platform: "INSTAGRAM" | "TIKTOK";
  username: string;
  disconnectedAt: Date | null;
}
interface InspirationRow {
  id: string;
  campaignId: string;
  publicCreatorId: string | null;
  platform: "INSTAGRAM" | "TIKTOK" | null;
  username: string | null;
}
interface PublicCreatorRow {
  id: string;
  platform: "INSTAGRAM" | "TIKTOK";
  username: string;
}

const store = vi.hoisted(() => ({
  campaigns: new Map<string, CampaignRow>(),
  memberships: [] as { brandId: string; creatorId: string }[],
  accounts: [] as AccountRow[],
  publicCreators: new Map<string, PublicCreatorRow>(),
  inspirations: new Map<string, InspirationRow>(),
  seq: 0,
  brandFindManyThrowsForBrand: null as string | null,
}));

vi.mock("@/lib/prisma", () => {
  const genId = () => `id-${++store.seq}`;

  const prisma = {
    campaign: {
      findMany: async ({ where, select, distinct }: any = {}) => {
        let list = [...store.campaigns.values()];
        if (where?.brandId !== undefined) {
          if (where.brandId === null) list = list.filter((c) => c.brandId === null);
          else if (where.brandId?.not === null)
            list = list.filter((c) => c.brandId !== null);
          else list = list.filter((c) => c.brandId === where.brandId);
        }
        if (where?.userId !== undefined) {
          if (typeof where.userId === "object" && "not" in where.userId) {
            list = list.filter((c) => c.userId !== where.userId.not);
          } else if (typeof where.userId === "object" && "in" in where.userId) {
            list = list.filter((c) => where.userId.in.includes(c.userId));
          } else {
            list = list.filter((c) => c.userId === where.userId);
          }
        }
        if (distinct?.includes("brandId")) {
          const seen = new Set<string | null>();
          list = list.filter((c) => {
            if (seen.has(c.brandId)) return false;
            seen.add(c.brandId);
            return true;
          });
        }
        return list.map((c) => {
          if (!select) return c;
          const out: any = {};
          for (const k of Object.keys(select)) out[k] = (c as any)[k];
          return out;
        });
      },
    },
    brandMembership: {
      findMany: async ({ where }: any = {}) => {
        if (
          store.brandFindManyThrowsForBrand &&
          where?.brandId === store.brandFindManyThrowsForBrand
        ) {
          throw new Error("Simulated brand-1 failure");
        }
        let list = [...store.memberships];
        if (where?.brandId) list = list.filter((m) => m.brandId === where.brandId);
        return list.map((m) => ({ ...m }));
      },
    },
    connectedAccount: {
      findMany: async ({ where }: any = {}) => {
        let list = [...store.accounts];
        if (where?.userId !== undefined) {
          if (typeof where.userId === "object" && "in" in where.userId) {
            list = list.filter((a) => where.userId.in.includes(a.userId));
          } else {
            list = list.filter((a) => a.userId === where.userId);
          }
        }
        if (where?.disconnectedAt === null)
          list = list.filter((a) => a.disconnectedAt === null);
        return list.map((a) => ({ ...a }));
      },
    },
    publicCreator: {
      upsert: async ({ where, create }: any) => {
        const key = `${where.platform_username.platform}:${where.platform_username.username}`;
        const existing = store.publicCreators.get(key);
        if (existing) return existing;
        const rec: PublicCreatorRow = {
          id: genId(),
          platform: create.platform,
          username: create.username,
        };
        store.publicCreators.set(key, rec);
        return rec;
      },
      findMany: async () => [...store.publicCreators.values()],
    },
    inspirationSource: {
      upsert: async ({ where, create }: any) => {
        const key = `${where.campaignId_publicCreatorId.campaignId}:${where.campaignId_publicCreatorId.publicCreatorId}`;
        if (store.inspirations.has(key)) return store.inspirations.get(key);
        const rec: InspirationRow = {
          id: genId(),
          campaignId: create.campaignId,
          publicCreatorId: create.publicCreatorId,
          platform: create.platform ?? null,
          username: create.username ?? null,
        };
        store.inspirations.set(key, rec);
        return rec;
      },
      findMany: async ({ where }: any = {}) => {
        let list = [...store.inspirations.values()];
        if (where?.campaignId?.in)
          list = list.filter((r) => where.campaignId.in.includes(r.campaignId));
        return list.map((r) => ({ ...r }));
      },
      deleteMany: async ({ where }: any) => {
        const toDelete: string[] = [];
        for (const [key, row] of store.inspirations.entries()) {
          let match = true;
          if (where.campaignId?.in && !where.campaignId.in.includes(row.campaignId))
            match = false;
          if (
            where.publicCreatorId?.in &&
            (!row.publicCreatorId || !where.publicCreatorId.in.includes(row.publicCreatorId))
          )
            match = false;
          if (where.id?.in && !where.id.in.includes(row.id)) match = false;
          if (match) toDelete.push(key);
        }
        for (const k of toDelete) store.inspirations.delete(k);
        return { count: toDelete.length };
      },
    },
    $transaction: async (fnOrArr: any) => {
      if (typeof fnOrArr === "function") return fnOrArr(prisma);
      return Promise.all(fnOrArr);
    },
  };

  return { prisma };
});

import { reconcileAllBrandInspirations } from "@/lib/brand-inspiration";

function reset() {
  store.campaigns.clear();
  store.memberships.length = 0;
  store.accounts.length = 0;
  store.publicCreators.clear();
  store.inspirations.clear();
  store.seq = 0;
  store.brandFindManyThrowsForBrand = null;
}

describe("reconcileAllBrandInspirations", () => {
  beforeEach(reset);

  it("returns zero counts when no brand campaigns exist", async () => {
    const result = await reconcileAllBrandInspirations();
    expect(result).toEqual({ brandsScanned: 0, sourcesAdded: 0, sourcesRemoved: 0 });
  });

  it("adds missing inspiration entries for drifted brands", async () => {
    store.campaigns.set("camp-a", { id: "camp-a", userId: "a", brandId: "brand-1" });
    store.campaigns.set("camp-b", { id: "camp-b", userId: "b", brandId: "brand-1" });
    store.memberships.push({ brandId: "brand-1", creatorId: "a" });
    store.memberships.push({ brandId: "brand-1", creatorId: "b" });
    store.accounts.push({ userId: "a", platform: "INSTAGRAM", username: "a_ig", disconnectedAt: null });
    store.accounts.push({ userId: "b", platform: "TIKTOK", username: "b_tt", disconnectedAt: null });

    const result = await reconcileAllBrandInspirations();

    expect(result.brandsScanned).toBe(1);
    // Expected: a_ig in camp-b, b_tt in camp-a → 2 additions
    expect(result.sourcesAdded).toBe(2);
    expect(result.sourcesRemoved).toBe(0);
  });

  it("errors in one brand do not block others", async () => {
    store.campaigns.set("camp-a", { id: "camp-a", userId: "a", brandId: "brand-1" });
    store.campaigns.set("camp-c", { id: "camp-c", userId: "c", brandId: "brand-2" });
    store.campaigns.set("camp-d", { id: "camp-d", userId: "d", brandId: "brand-2" });
    store.memberships.push({ brandId: "brand-1", creatorId: "a" });
    store.memberships.push({ brandId: "brand-2", creatorId: "c" });
    store.memberships.push({ brandId: "brand-2", creatorId: "d" });
    store.accounts.push({ userId: "c", platform: "INSTAGRAM", username: "c_ig", disconnectedAt: null });
    store.accounts.push({ userId: "d", platform: "TIKTOK", username: "d_tt", disconnectedAt: null });

    // Make brand-1 throw
    store.brandFindManyThrowsForBrand = "brand-1";

    const result = await reconcileAllBrandInspirations();

    // brand-2 should still be scanned successfully
    expect(result.brandsScanned).toBe(1); // only brand-2 counted (brand-1 threw)
    expect(result.sourcesAdded).toBe(2);
  });
});
