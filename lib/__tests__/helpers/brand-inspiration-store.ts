/**
 * Shared in-memory Prisma store for lib/brand-inspiration.ts tests.
 *
 * Models exactly the tables/queries the campaign-scoped inspiration sync
 * touches: Campaign (brand/master grouping), BrandMembership,
 * ConnectedAccount (campaign attachment), PostTarget→ScheduledPost
 * (campaign posting activity), PublicCreator, CampaignRefreshLink (origin
 * MANUAL vs CAMPAIGN).
 *
 * Usage (per test file — the singleton is per-file thanks to fork pooling):
 *
 *   vi.mock("@/lib/prisma", async () => {
 *     const m = await import("../helpers/brand-inspiration-store");
 *     return { prisma: m.createPrismaMock(m.getStore()) };
 *   });
 *   vi.mock("@/lib/refresh/targets", async () => {
 *     const m = await import("../helpers/brand-inspiration-store");
 *     return m.createTargetsMock(m.getStore());
 *   });
 */

export type TestPlatform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK";
export type TestOrigin = "MANUAL" | "CAMPAIGN";

export interface StoreCampaign {
  id: string;
  userId: string;
  brandId: string | null;
  masterCampaignId: string | null;
  isMaster: boolean;
  archivedAt: Date | null;
}

export interface StoreMembership {
  brandId: string;
  creatorId: string;
}

export interface StoreAccount {
  id: string;
  userId: string;
  campaignId: string | null;
  platform: TestPlatform;
  username: string;
  disconnectedAt: Date | null;
}

/** A PostTarget joined to its ScheduledPost's campaignId. */
export interface StorePostTarget {
  accountId: string;
  campaignId: string | null;
}

export interface StorePublicCreator {
  id: string;
  platform: TestPlatform;
  username: string;
}

export interface StoreRefreshLink {
  id: string;
  campaignId: string;
  publicCreatorId: string | null;
  platform: TestPlatform | null;
  username: string | null;
  origin: TestOrigin;
}

export interface InspoStore {
  campaigns: Map<string, StoreCampaign>;
  memberships: StoreMembership[];
  accounts: StoreAccount[];
  postTargets: StorePostTarget[];
  publicCreators: Map<string, StorePublicCreator>; // key: PLATFORM:username (exact case)
  refreshLinks: Map<string, StoreRefreshLink>; // key: campaignId:publicCreatorId
  seq: number;
  /** Make campaign.findMany throw for this brandId (error-isolation tests). */
  campaignFindManyThrowsForBrand: string | null;
  /**
   * Make publicCreator.upsert throw for these `PLATFORM:username` keys —
   * simulates a provider/DB resolution outage (delete-blocking guard tests).
   */
  publicCreatorUpsertThrowsFor: Set<string>;
}

const singleton: InspoStore = {
  campaigns: new Map(),
  memberships: [],
  accounts: [],
  postTargets: [],
  publicCreators: new Map(),
  refreshLinks: new Map(),
  seq: 0,
  campaignFindManyThrowsForBrand: null,
  publicCreatorUpsertThrowsFor: new Set(),
};

export function getStore(): InspoStore {
  return singleton;
}

export function resetStore(store: InspoStore = singleton): void {
  store.campaigns.clear();
  store.memberships.length = 0;
  store.accounts.length = 0;
  store.postTargets.length = 0;
  store.publicCreators.clear();
  store.refreshLinks.clear();
  store.seq = 0;
  store.campaignFindManyThrowsForBrand = null;
  store.publicCreatorUpsertThrowsFor.clear();
}

// ─── Seed helpers ──────────────────────────────────────────────────────────

export function addCampaign(
  store: InspoStore,
  campaign: {
    id: string;
    userId: string;
    brandId?: string | null;
    masterCampaignId?: string | null;
    isMaster?: boolean;
    archivedAt?: Date | null;
  },
): StoreCampaign {
  const row: StoreCampaign = {
    id: campaign.id,
    userId: campaign.userId,
    brandId: campaign.brandId ?? null,
    masterCampaignId: campaign.masterCampaignId ?? null,
    isMaster: campaign.isMaster ?? false,
    archivedAt: campaign.archivedAt ?? null,
  };
  store.campaigns.set(row.id, row);
  return row;
}

export function addMembership(store: InspoStore, brandId: string, creatorId: string): void {
  store.memberships.push({ brandId, creatorId });
}

export function addAccount(
  store: InspoStore,
  account: {
    userId: string;
    platform: TestPlatform;
    username: string;
    campaignId?: string | null;
    disconnectedAt?: Date | null;
  },
): StoreAccount {
  const row: StoreAccount = {
    id: `acct-${++store.seq}`,
    userId: account.userId,
    campaignId: account.campaignId ?? null,
    platform: account.platform,
    username: account.username,
    disconnectedAt: account.disconnectedAt ?? null,
  };
  store.accounts.push(row);
  return row;
}

/** Record that `account` was targeted by a post of `campaignId`. */
export function addPostTarget(
  store: InspoStore,
  accountId: string,
  campaignId: string | null,
): void {
  store.postTargets.push({ accountId, campaignId });
}

export function addPublicCreator(
  store: InspoStore,
  platform: TestPlatform,
  username: string,
  id?: string,
): StorePublicCreator {
  const row: StorePublicCreator = { id: id ?? `pc-${++store.seq}`, platform, username };
  store.publicCreators.set(`${platform}:${username}`, row);
  return row;
}

/**
 * Force publicCreator.upsert to throw for this account — simulates a
 * per-account resolution failure (delete-blocking guard tests).
 */
export function failPublicCreatorUpsert(
  store: InspoStore,
  platform: TestPlatform,
  username: string,
): void {
  store.publicCreatorUpsertThrowsFor.add(`${platform}:${username}`);
}

/** Seed an existing inspiration link (e.g. pre-fix over-synced rows). */
export function addRefreshLink(
  store: InspoStore,
  link: {
    campaignId: string;
    publicCreatorId: string;
    platform: TestPlatform;
    username: string;
    origin: TestOrigin;
  },
): StoreRefreshLink {
  const row: StoreRefreshLink = {
    id: `link-${++store.seq}`,
    campaignId: link.campaignId,
    publicCreatorId: link.publicCreatorId,
    platform: link.platform,
    username: link.username,
    origin: link.origin,
  };
  store.refreshLinks.set(`${row.campaignId}:${row.publicCreatorId}`, row);
  return row;
}

// ─── Assertion helpers ─────────────────────────────────────────────────────

export function linksForCampaign(store: InspoStore, campaignId: string): StoreRefreshLink[] {
  return [...store.refreshLinks.values()].filter((r) => r.campaignId === campaignId);
}

export function linkUsernames(store: InspoStore, campaignId: string): string[] {
  return linksForCampaign(store, campaignId)
    .map((r) => r.username ?? "")
    .sort();
}

// ─── Query matching ────────────────────────────────────────────────────────

/* eslint-disable @typescript-eslint/no-explicit-any */

function matchScalarOrOps(value: unknown, cond: any): boolean {
  if (cond === undefined) return true;
  if (cond === null) return value === null;
  if (typeof cond === "object") {
    if ("in" in cond) return cond.in.includes(value);
    if ("not" in cond) {
      if (cond.not === null) return value !== null;
      return value !== cond.not;
    }
    if ("equals" in cond) {
      if (cond.mode === "insensitive" && typeof value === "string") {
        return value.toLowerCase() === String(cond.equals).toLowerCase();
      }
      return value === cond.equals;
    }
    return true;
  }
  return value === cond;
}

function project<T extends Record<string, unknown>>(row: T, select: any): any {
  if (!select) return { ...row };
  const out: any = {};
  for (const key of Object.keys(select)) out[key] = row[key];
  return out;
}

// ─── Prisma mock ───────────────────────────────────────────────────────────

export function createPrismaMock(store: InspoStore) {
  const prisma = {
    campaign: {
      findUnique: async ({ where }: any) => {
        if (where?.id) return store.campaigns.get(where.id) ?? null;
        return null;
      },
      findMany: async ({ where, select, distinct }: any = {}) => {
        if (
          store.campaignFindManyThrowsForBrand !== null &&
          where?.brandId === store.campaignFindManyThrowsForBrand
        ) {
          throw new Error(`Simulated failure for ${where.brandId}`);
        }
        let list = [...store.campaigns.values()];
        if (where?.brandId !== undefined) {
          list = list.filter((c) => matchScalarOrOps(c.brandId, where.brandId));
        }
        if (where?.masterCampaignId !== undefined) {
          list = list.filter((c) =>
            matchScalarOrOps(c.masterCampaignId, where.masterCampaignId),
          );
        }
        if (where?.userId !== undefined) {
          list = list.filter((c) => matchScalarOrOps(c.userId, where.userId));
        }
        if (where?.archivedAt !== undefined) {
          list = list.filter((c) => matchScalarOrOps(c.archivedAt, where.archivedAt));
        }
        if (distinct) {
          const keys: string[] = Array.isArray(distinct) ? distinct : [distinct];
          const seen = new Set<string>();
          list = list.filter((c) => {
            const key = keys.map((k) => String((c as any)[k])).join("|");
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          });
        }
        return list.map((c) => project(c as any, select));
      },
    },
    brandMembership: {
      findMany: async ({ where, select }: any = {}) => {
        let list = [...store.memberships];
        if (where?.brandId !== undefined) {
          list = list.filter((m) => matchScalarOrOps(m.brandId, where.brandId));
        }
        if (where?.creatorId !== undefined) {
          list = list.filter((m) => matchScalarOrOps(m.creatorId, where.creatorId));
        }
        return list.map((m) => project(m as any, select));
      },
    },
    connectedAccount: {
      findMany: async ({ where, select }: any = {}) => {
        let list = [...store.accounts];
        if (where?.userId !== undefined) {
          list = list.filter((a) => matchScalarOrOps(a.userId, where.userId));
        }
        if (where?.campaignId !== undefined) {
          list = list.filter((a) => matchScalarOrOps(a.campaignId, where.campaignId));
        }
        if (where?.disconnectedAt !== undefined) {
          list = list.filter((a) => matchScalarOrOps(a.disconnectedAt, where.disconnectedAt));
        }
        if (where?.platform !== undefined) {
          list = list.filter((a) => matchScalarOrOps(a.platform, where.platform));
        }
        return list.map((a) => project(a as any, select));
      },
    },
    postTarget: {
      findMany: async ({ where }: any = {}) => {
        const accountById = new Map(store.accounts.map((a) => [a.id, a]));
        let list = store.postTargets
          .map((t) => ({ target: t, account: accountById.get(t.accountId) }))
          .filter((x): x is { target: StorePostTarget; account: StoreAccount } =>
            Boolean(x.account),
          );
        if (where?.scheduledPost?.campaignId !== undefined) {
          list = list.filter((x) =>
            matchScalarOrOps(x.target.campaignId, where.scheduledPost.campaignId),
          );
        }
        if (where?.connectedAccount !== undefined) {
          const ca = where.connectedAccount;
          if (ca.disconnectedAt !== undefined) {
            list = list.filter((x) =>
              matchScalarOrOps(x.account.disconnectedAt, ca.disconnectedAt),
            );
          }
          if (ca.platform !== undefined) {
            list = list.filter((x) => matchScalarOrOps(x.account.platform, ca.platform));
          }
        }
        return list.map((x) => ({
          scheduledPost: { campaignId: x.target.campaignId },
          connectedAccount: {
            userId: x.account.userId,
            platform: x.account.platform,
            username: x.account.username,
          },
        }));
      },
    },
    publicCreator: {
      upsert: async ({ where, create }: any) => {
        const key = `${where.platform_username.platform}:${where.platform_username.username}`;
        if (store.publicCreatorUpsertThrowsFor.has(key)) {
          throw new Error(`Simulated publicCreator upsert failure for ${key}`);
        }
        const existing = store.publicCreators.get(key);
        if (existing) return existing;
        const rec: StorePublicCreator = {
          id: `pc-${++store.seq}`,
          platform: create.platform,
          username: create.username,
        };
        store.publicCreators.set(key, rec);
        return rec;
      },
      findMany: async ({ where, select }: any = {}) => {
        let list = [...store.publicCreators.values()];
        if (where?.OR) {
          list = list.filter((pc) =>
            where.OR.some(
              (cond: any) =>
                matchScalarOrOps(pc.platform, cond.platform) &&
                matchScalarOrOps(pc.username, cond.username),
            ),
          );
        }
        return list.map((pc) => project(pc as any, select));
      },
    },
    campaignRefreshLink: {
      findMany: async ({ where }: any = {}) => {
        let list = [...store.refreshLinks.values()];
        if (where?.campaignId !== undefined) {
          list = list.filter((r) => matchScalarOrOps(r.campaignId, where.campaignId));
        }
        if (where?.origin !== undefined) {
          list = list.filter((r) => matchScalarOrOps(r.origin, where.origin));
        }
        if (where?.target?.publicCreatorId !== undefined) {
          list = list.filter((r) =>
            matchScalarOrOps(r.publicCreatorId, where.target.publicCreatorId),
          );
        }
        return list.map((r) => ({
          id: r.id,
          campaignId: r.campaignId,
          origin: r.origin,
          target: { publicCreatorId: r.publicCreatorId },
        }));
      },
      deleteMany: async ({ where }: any) => {
        const toDelete: string[] = [];
        for (const [key, row] of store.refreshLinks.entries()) {
          if (where?.id?.in && !where.id.in.includes(row.id)) continue;
          if (where?.campaignId !== undefined && !matchScalarOrOps(row.campaignId, where.campaignId)) continue;
          if (where?.origin !== undefined && !matchScalarOrOps(row.origin, where.origin)) continue;
          toDelete.push(key);
        }
        for (const k of toDelete) store.refreshLinks.delete(k);
        return { count: toDelete.length };
      },
    },
    $transaction: async (fnOrArr: any) => {
      if (typeof fnOrArr === "function") return fnOrArr(prisma);
      return Promise.all(fnOrArr);
    },
  };

  return prisma;
}

// ─── lib/refresh/targets mock ──────────────────────────────────────────────

export function createTargetsMock(store: InspoStore) {
  return {
    linkPublicCreatorToCampaign: async (input: {
      campaignId: string;
      publicCreatorId: string;
      platform: string;
      username: string;
      origin: TestOrigin;
    }): Promise<string> => {
      const key = `${input.campaignId}:${input.publicCreatorId}`;
      const existing = store.refreshLinks.get(key);
      if (existing) {
        // Mirrors linkTargetToCampaign's origin-keyed upsert update arm:
        // origin is CREATE-ONLY for the sync path, so a CAMPAIGN link never
        // flips an existing row's origin; a MANUAL link still upgrades it.
        if (input.origin !== "CAMPAIGN") existing.origin = input.origin;
        return existing.id;
      }
      const rec: StoreRefreshLink = {
        id: `link-${++store.seq}`,
        campaignId: input.campaignId,
        publicCreatorId: input.publicCreatorId,
        platform: input.platform as TestPlatform,
        username: input.username,
        origin: input.origin,
      };
      store.refreshLinks.set(key, rec);
      return rec.id;
    },
    deleteCampaignRefreshLinks: async (where: any): Promise<number> => {
      const toDelete: string[] = [];
      for (const [key, row] of store.refreshLinks.entries()) {
        if (where?.campaignId !== undefined && !matchScalarOrOps(row.campaignId, where.campaignId)) continue;
        if (where?.origin !== undefined && !matchScalarOrOps(row.origin, where.origin)) continue;
        if (where?.target?.publicCreatorId !== undefined) {
          if (!matchScalarOrOps(row.publicCreatorId, where.target.publicCreatorId)) continue;
        }
        // where.target.kind is always PUBLIC_CREATOR in this store — every
        // stored link is a public-creator link, so no extra filtering needed.
        toDelete.push(key);
      }
      for (const k of toDelete) store.refreshLinks.delete(k);
      return toDelete.length;
    },
  };
}
