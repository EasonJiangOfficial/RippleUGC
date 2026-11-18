/**
 * Shared in-memory Prisma store for lib/brand-inspiration.ts tests.
 *
 * Models exactly the tables/queries the campaign-scoped inspiration sync
 * touches: Campaign (brand/master grouping), BrandMembership,
 * ConnectedAccount (campaign attachment), PostTarget→ScheduledPost
 * (campaign posting activity), PublicCreator, RefreshTarget (lowercased
 * dedupKey — ONE target per platform+handle identity, repointable to a
 * different PublicCreator row like production's upsert), and
 * CampaignRefreshLink keyed by (campaignId, targetId) with origin MANUAL vs
 * CAMPAIGN. PublicCreator's unique key is exact-case (mixed-case legacy rows
 * can coexist with the lowercase row for one handle), while dedupKey
 * lowercases — both mirrored here so casing bugs are reproducible.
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
  /** Denormalized MAX(video.viewCount) — mirrors PublicCreator.maxVideoViews. */
  maxVideoViews: number;
  scrapeError: string | null;
  /** Count of PublicCreatorVideo rows — mirrors the `_count.videos` select. */
  videoCount: number;
  isPopular: boolean;
  popularCampaignId: string | null;
  handleDeadAt: Date | null;
}

/**
 * Mirrors RefreshTarget for PUBLIC_CREATOR targets: exactly ONE row per
 * lowercased `pc:PLATFORM:username` dedupKey, whose publicCreatorId is
 * REPOINTED on upsert (production `update: { publicCreatorId }`).
 */
export interface StoreRefreshTarget {
  id: string;
  publicCreatorId: string;
}

export interface StoreRefreshLink {
  id: string;
  campaignId: string;
  /** The shared RefreshTarget this link renders through (production join). */
  targetId: string;
  platform: TestPlatform | null;
  /** Username at seed/create time — rendering resolves via the target. */
  username: string | null;
  origin: TestOrigin;
}

export interface InspoStore {
  campaigns: Map<string, StoreCampaign>;
  memberships: StoreMembership[];
  accounts: StoreAccount[];
  postTargets: StorePostTarget[];
  publicCreators: Map<string, StorePublicCreator>; // key: PLATFORM:username (exact case)
  refreshTargets: Map<string, StoreRefreshTarget>; // key: dedupKey (lowercased)
  refreshLinks: Map<string, StoreRefreshLink>; // key: campaignId:targetId
  seq: number;
  /** Make campaign.findMany throw for this brandId (error-isolation tests). */
  campaignFindManyThrowsForBrand: string | null;
  /**
   * Make publicCreator.upsert throw for these `PLATFORM:username` keys —
   * simulates a provider/DB resolution outage (delete-blocking guard tests).
   */
  publicCreatorUpsertThrowsFor: Set<string>;
  /** Counts connectedAccount.findMany calls (see onConnectedAccountFindMany). */
  connectedAccountFindManyCalls: number;
  /**
   * Invoked at the START of every connectedAccount.findMany with the 1-based
   * call number — lets tests mutate the store BETWEEN the sync's snapshot
   * read (call 1) and its fresh re-verify read (call 2) to simulate an
   * account being moved mid-run (reconcile-vs-move race tests).
   */
  onConnectedAccountFindMany: ((call: number) => void) | null;
}

const singleton: InspoStore = {
  campaigns: new Map(),
  memberships: [],
  accounts: [],
  postTargets: [],
  publicCreators: new Map(),
  refreshTargets: new Map(),
  refreshLinks: new Map(),
  seq: 0,
  campaignFindManyThrowsForBrand: null,
  publicCreatorUpsertThrowsFor: new Set(),
  connectedAccountFindManyCalls: 0,
  onConnectedAccountFindMany: null,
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
  store.refreshTargets.clear();
  store.refreshLinks.clear();
  store.seq = 0;
  store.campaignFindManyThrowsForBrand = null;
  store.publicCreatorUpsertThrowsFor.clear();
  store.connectedAccountFindManyCalls = 0;
  store.onConnectedAccountFindMany = null;
}

// ─── Target identity (mirrors lib/refresh/targets.ts) ─────────────────────

/** Production publicCreatorDedupKey: lowercased, one target per identity. */
function dedupKeyFor(platform: string, username: string): string {
  return `pc:${platform}:${username.toLowerCase()}`;
}

/**
 * Mirrors ensurePublicCreatorTarget: upsert by dedupKey — NON-REPOINTING. An
 * existing target keeps its current PublicCreator row (production writes
 * nothing on the conflict arm); only a genuinely-new dedupKey creates a
 * target with the caller's row.
 */
function ensureTarget(
  store: InspoStore,
  publicCreatorId: string,
  platform: string,
  username: string,
): StoreRefreshTarget {
  const key = dedupKeyFor(platform, username);
  const existing = store.refreshTargets.get(key);
  if (existing) return existing;
  const rec: StoreRefreshTarget = { id: `rt-${++store.seq}`, publicCreatorId };
  store.refreshTargets.set(key, rec);
  return rec;
}

function targetById(store: InspoStore, targetId: string): StoreRefreshTarget | null {
  for (const t of store.refreshTargets.values()) {
    if (t.id === targetId) return t;
  }
  return null;
}

/** The link's CURRENT PublicCreator id, resolved through its target. */
export function linkPublicCreatorId(store: InspoStore, link: StoreRefreshLink): string | null {
  return targetById(store, link.targetId)?.publicCreatorId ?? null;
}

function publicCreatorById(store: InspoStore, id: string): StorePublicCreator | null {
  for (const pc of store.publicCreators.values()) {
    if (pc.id === id) return pc;
  }
  return null;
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

/**
 * `idOrOpts` accepts either a bare id string (existing call sites) or an
 * options object carrying the view-signal fields (maxVideoViews,
 * scrapeError, videoCount) used by the most-viral-account-per-creator
 * selection tests — kept as a union so no existing call site needed to
 * change.
 */
export function addPublicCreator(
  store: InspoStore,
  platform: TestPlatform,
  username: string,
  idOrOpts?:
    | string
    | {
        id?: string;
        maxVideoViews?: number;
        scrapeError?: string | null;
        videoCount?: number;
        isPopular?: boolean;
        popularCampaignId?: string | null;
        handleDeadAt?: Date | null;
      },
): StorePublicCreator {
  const opts = typeof idOrOpts === "string" ? { id: idOrOpts } : (idOrOpts ?? {});
  const row: StorePublicCreator = {
    id: opts.id ?? `pc-${++store.seq}`,
    platform,
    username,
    maxVideoViews: opts.maxVideoViews ?? 0,
    scrapeError: opts.scrapeError ?? null,
    videoCount: opts.videoCount ?? 0,
    isPopular: opts.isPopular ?? false,
    popularCampaignId: opts.popularCampaignId ?? null,
    handleDeadAt: opts.handleDeadAt ?? null,
  };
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

/**
 * Seed an existing inspiration link (e.g. pre-fix over-synced rows). Routes
 * through the shared RefreshTarget like production — seeding a second link
 * for the same campaign + (platform, lowercased username) identity throws,
 * because the dedupKey makes that state impossible in production.
 */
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
  const target = ensureTarget(store, link.publicCreatorId, link.platform, link.username);
  const key = `${link.campaignId}:${target.id}`;
  if (store.refreshLinks.has(key)) {
    throw new Error(
      `Fixture impossible in production: ${link.campaignId} already links ` +
        `${dedupKeyFor(link.platform, link.username)} (one link per campaign+target)`,
    );
  }
  const row: StoreRefreshLink = {
    id: `link-${++store.seq}`,
    campaignId: link.campaignId,
    targetId: target.id,
    platform: link.platform,
    username: link.username,
    origin: link.origin,
  };
  store.refreshLinks.set(key, row);
  return row;
}

// ─── Assertion helpers ─────────────────────────────────────────────────────

export function linksForCampaign(store: InspoStore, campaignId: string): StoreRefreshLink[] {
  return [...store.refreshLinks.values()].filter((r) => r.campaignId === campaignId);
}

/** Rendered usernames: resolved through target → PublicCreator, like the read path. */
export function linkUsernames(store: InspoStore, campaignId: string): string[] {
  return linksForCampaign(store, campaignId)
    .map((r) => {
      const pcId = linkPublicCreatorId(store, r);
      const pc = pcId ? publicCreatorById(store, pcId) : null;
      return pc?.username ?? r.username ?? "";
    })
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
        if (where?.OR) {
          list = list.filter((c) =>
            (where.OR as any[]).some((cond) =>
              Object.entries(cond).every(([k, v]) =>
                matchScalarOrOps((c as any)[k], v),
              ),
            ),
          );
        }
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
        store.connectedAccountFindManyCalls += 1;
        store.onConnectedAccountFindMany?.(store.connectedAccountFindManyCalls);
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
    refreshTarget: {
      // The sync resolves handle identities by dedupKey (`in` lookup) and
      // adopts the target's CURRENT PublicCreator row.
      findMany: async ({ where }: any = {}) => {
        const out: { dedupKey: string; publicCreatorId: string | null }[] = [];
        for (const [dedupKey, t] of store.refreshTargets.entries()) {
          if (where?.dedupKey !== undefined && !matchScalarOrOps(dedupKey, where.dedupKey)) {
            continue;
          }
          out.push({ dedupKey, publicCreatorId: t.publicCreatorId });
        }
        return out;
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
          maxVideoViews: 0,
          scrapeError: null,
          videoCount: 0,
          isPopular: false,
          popularCampaignId: null,
          handleDeadAt: null,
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
        if (where?.id !== undefined) {
          list = list.filter((pc) => matchScalarOrOps(pc.id, where.id));
        }
        if (where?.isPopular !== undefined) {
          list = list.filter((pc) => pc.isPopular === where.isPopular);
        }
        if (where?.popularCampaignId !== undefined) {
          list = list.filter((pc) =>
            matchScalarOrOps(pc.popularCampaignId, where.popularCampaignId),
          );
        }
        if (where?.platform !== undefined) {
          list = list.filter((pc) => matchScalarOrOps(pc.platform, where.platform));
        }
        if (where?.handleDeadAt === null) {
          list = list.filter((pc) => pc.handleDeadAt === null);
        }
        // No `_count.videos` here on purpose. The view-signal lookup must not
        // use that relation count (it scans every creator's videos; 2026-11-16
        // audit, R2); it reads `publicCreatorVideo.groupBy` below.
        return list.map((pc) => project(pc as any, select));
      },
      // Case-insensitive identity adopt (fix a): a target-less mixed-case row
      // must be ADOPTED rather than forked into a parallel lowercase row.
      // Mirrors the lower(username) index lookup.
      findFirst: async ({ where, select }: any = {}) => {
        const match = [...store.publicCreators.values()].find(
          (pc) =>
            matchScalarOrOps(pc.platform, where?.platform) &&
            matchScalarOrOps(pc.username, where?.username),
        );
        return match ? project(match as any, select) : null;
      },
    },
    // The view-signal lookup's bounded "which of THESE creators have any
    // video" read. Like Postgres, a creator with no videos returns no group.
    publicCreatorVideo: {
      groupBy: async ({ by, where }: any) => {
        if (by?.[0] !== "creatorId" || !where?.creatorId?.in) {
          throw new Error("store: unsupported publicCreatorVideo.groupBy shape");
        }
        return [...store.publicCreators.values()]
          .filter((pc) => where.creatorId.in.includes(pc.id) && pc.videoCount > 0)
          .map((pc) => ({ creatorId: pc.id, _count: { _all: pc.videoCount } }));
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
        // publicCreatorId resolves through the shared target (production join)
        // — NOT a value frozen on the link row at creation time.
        if (where?.target?.publicCreatorId !== undefined) {
          list = list.filter((r) =>
            matchScalarOrOps(linkPublicCreatorId(store, r), where.target.publicCreatorId),
          );
        }
        return list.map((r) => ({
          id: r.id,
          campaignId: r.campaignId,
          origin: r.origin,
          target: { publicCreatorId: linkPublicCreatorId(store, r) },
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
      // Mirrors ensurePublicCreatorTarget: the lowercased dedupKey resolves to
      // ONE shared target, repointed to the given PublicCreator row.
      const target = ensureTarget(
        store,
        input.publicCreatorId,
        input.platform,
        input.username,
      );
      const key = `${input.campaignId}:${target.id}`;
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
        targetId: target.id,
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
          // Resolve through the target — a repointed target matches its
          // CURRENT PublicCreator row, exactly like the production join.
          if (!matchScalarOrOps(linkPublicCreatorId(store, row), where.target.publicCreatorId)) continue;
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
