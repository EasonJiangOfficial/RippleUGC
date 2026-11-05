/**
 * A fake database for the coach route tests (deals and accounts under
 * /api/org/members/[creatorId]/**). Not a test file: the route tests import it
 * from their `vi.mock` factories.
 *
 * It EVALUATES the where it is handed: equality, `in`, `not`, case-insensitive
 * `equals`, AND / OR / NOT, and the relations the coach writes use (the
 * roster membership on a deal's or an account's `user`, the deal's `brand`
 * org by `is`, an override's `campaign`). Any other key THROWS, so a widened or reshaped filter
 * (an account requirement creeping back onto the deal set, say) goes red.
 * `$transaction` runs one callback at a time, which is what the advisory locks
 * the real code takes give it. `updateMany` / `create` on a campaign bump
 * `updatedAt` the way Prisma's `@updatedAt` does.
 */
import { vi } from "vitest";

export type Seat = { userId: string; brandId: string; role: string; orgType: "BRAND" | "COMMUNITY" };

export type FakeDeal = Record<string, unknown> & {
  id: string;
  userId: string;
  name: string;
  updatedAt: Date;
  archivedAt: Date | null;
};

export type FakeAccount = Record<string, unknown> & {
  id: string;
  userId: string;
  platform: string;
  platformUserId: string;
  username: string;
  provider: string;
  accessToken: string;
  campaignId: string | null;
  disconnectedAt: Date | null;
};

export const world = {
  seats: [] as Seat[],
  orgs: {} as Record<string, { role: string; orgType: string; brandName: string | null; name: string | null }>,
  /** `role` feeds the join's creator-capable check (set it to "CREATOR" to join). */
  students: {} as Record<string, { name: string | null; email: string; adminRole?: string | null; role?: string }>,
  members: new Set<string>(),
  deals: [] as FakeDeal[],
  accounts: [] as FakeAccount[],
  notifications: [] as Record<string, unknown>[],
  rateCounts: new Map<string, number>(),
  /** The student's plan cap. Unset = uncapped. */
  caps: {} as Record<string, { plan: string; limit: number; trialEnded?: boolean }>,
  /** CreatorPaymentOverride rows: `campaignId` names a deal in `deals`; unset pay fields inherit. */
  overrides: [] as (Record<string, unknown> & { id: string; creatorId: string; campaignId: string; createdAt: Date })[],
  clock: Date.parse("2026-11-03T12:00:00.000Z"),
};

let seq = 0;
const nextId = (prefix: string) => `${prefix}-new-${++seq}`;

/** A deal with every editable column set to the schema default. */
export function fakeDeal(over: Partial<FakeDeal> & { id: string }): FakeDeal {
  return {
    userId: "creator-1",
    name: over.id,
    description: null,
    color: "#3B82F6",
    defaultHashtags: null,
    dailyVideos: 1,
    paymentPerVideo: null,
    basePayMinViews: 0,
    viewBonuses: null,
    viewBonusMode: "REPLACE",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: null,
    cpmMode: "ADD",
    cpmMinViews: null,
    tierEvaluationMode: "PER_VIDEO",
    viewAggregationMode: "HIGHEST",
    viewFreezeDays: null,
    retainerEnabled: false,
    retainerAmount: null,
    flatRateEnabled: false,
    flatRateAmount: null,
    notes: null,
    budgetCap: null,
    isMaster: false,
    isJoinable: false,
    brandId: null,
    masterCampaignId: null,
    archivedAt: null,
    archiveReason: null,
    fulfilment: "NORMAL",
    updatedAt: new Date("2026-10-27T10:00:00.000Z"),
    ...over,
  };
}

export function fakeAccount(over: Partial<FakeAccount> & { id: string }): FakeAccount {
  return {
    userId: "creator-1",
    platform: "INSTAGRAM",
    platformUserId: `ig-${over.id}`,
    username: over.id,
    provider: "POST_FOR_ME",
    accessToken: "enc:token",
    refreshToken: null,
    tokenExpiresAt: null,
    providerAccountId: null,
    needsReauthAt: null,
    campaignId: null,
    disconnectedAt: null,
    ...over,
  };
}

function cond(value: unknown, c: unknown): boolean {
  if (c === null) return value === null || value === undefined;
  if (c instanceof Date) return value instanceof Date && value.getTime() === c.getTime();
  if (typeof c !== "object") return value === c;
  const o = c as Record<string, unknown>;
  if ("in" in o) return (o.in as unknown[]).includes(value);
  if ("not" in o) return o.not === null ? value !== null && value !== undefined : value !== o.not;
  if ("equals" in o) {
    return o.mode === "insensitive"
      ? String(value).toLowerCase() === String(o.equals).toLowerCase()
      : value === o.equals;
  }
  throw new Error(`unknown condition ${JSON.stringify(c)}`);
}

type Relations = Record<string, (row: Record<string, unknown>, c: unknown) => boolean>;

function matchRow(row: Record<string, unknown>, where: Record<string, unknown>, rel: Relations): boolean {
  for (const [key, c] of Object.entries(where ?? {})) {
    if (key === "AND") {
      if (!(c as Record<string, unknown>[]).every((w) => matchRow(row, w, rel))) return false;
    } else if (key === "OR") {
      if (!(c as Record<string, unknown>[]).some((w) => matchRow(row, w, rel))) return false;
    } else if (key === "NOT") {
      const all = Array.isArray(c) ? (c as Record<string, unknown>[]) : [c as Record<string, unknown>];
      if (all.some((w) => matchRow(row, w, rel))) return false;
    } else if (key in rel) {
      if (!rel[key](row, c)) return false;
    } else if (!(key in row)) {
      throw new Error(`unknown where key ${key}`);
    } else if (!cond(row[key], c)) {
      return false;
    }
  }
  return true;
}

const dealRelations: Relations = {
  user: (row, c) => {
    const brandId = (c as { creatorMemberships: { some: { brandId: string } } }).creatorMemberships.some.brandId;
    return world.members.has(`${brandId}|${row.userId}`);
  },
  // A deal's live accounts: `some` matched with the account rules.
  connectedAccounts: (row, c) => {
    const some = (c as { some?: Record<string, unknown> }).some;
    if (!some) throw new Error(`unknown connectedAccounts condition ${JSON.stringify(c)}`);
    return world.accounts.some((a) => a.campaignId === row.id && matchAccount(a, some));
  },
  brand: (row, c) => {
    const o = c as { is?: Record<string, unknown> | null };
    if (!("is" in o)) throw new Error(`unknown brand condition ${JSON.stringify(c)}`);
    const org = brandOf(row);
    return o.is === null ? org === null : org !== null && matchRow(org, o.is!, {});
  },
};

export const matchDeal = (d: FakeDeal, where: Record<string, unknown>) => matchRow(d, where, dealRelations);
// An account's `user` is the same roster relation a deal's is.
export const matchAccount = (a: FakeAccount, where: Record<string, unknown>) => matchRow(a, where, { user: dealRelations.user });

/** An override's `campaign` relation: the deal it names, matched on the where's fields. */
function matchOverride(o: (typeof world.overrides)[number], where: Record<string, unknown>): boolean {
  const { campaign, ...rest } = where as { campaign?: Record<string, unknown> };
  if (campaign) {
    const deal = world.deals.find((d) => d.id === o.campaignId);
    if (!deal || !matchDeal(deal, campaign)) return false;
  }
  return matchRow(o, rest, {});
}

/** A deal's `brand` relation: the org it names in `world.orgs`, or null. */
function brandOf(row: Record<string, unknown>) {
  const org = typeof row.brandId === "string" ? world.orgs[row.brandId] : undefined;
  return org ? { orgType: org.orgType, brandName: org.brandName, name: org.name } : null;
}

function pick(row: Record<string, unknown>, select: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(select).map(([k, v]) => [
      k,
      v === true ? row[k] : k === "brand" ? brandOf(row) : k === "niche" ? (row.niche ?? null) : [],
    ]),
  );
}

function dealShape(d: FakeDeal, args: { select?: Record<string, unknown>; include?: Record<string, unknown> }) {
  if (args.select) return pick(d, args.select);
  return { ...d, brand: brandOf(d), connectedAccounts: [] };
}

function bump(): Date {
  world.clock += 1000;
  return new Date(world.clock);
}

function nameTaken(userId: string, name: unknown, selfId: string | null) {
  return world.deals.some((o) => o.id !== selfId && o.userId === userId && o.archivedAt === null && o.name === name);
}

const P2002 = () =>
  Object.assign(new Error("Unique constraint failed"), { code: "P2002", meta: { target: "Campaign_userId_name_active_key" } });

let txChain: Promise<unknown> = Promise.resolve();

export const mockPrisma = {
  brandTeamMember: {
    findMany: vi.fn(
      async (args: { where: { userId: string; role?: { in?: string[] }; brand?: { orgType?: string } } }) =>
        world.seats
          .filter((s) => s.userId === args.where.userId)
          .filter((s) => (args.where.role?.in ? args.where.role.in.includes(s.role) : true))
          .filter((s) => (args.where.brand?.orgType ? s.orgType === args.where.brand.orgType : true))
          .map((s) => ({ brandId: s.brandId, role: s.role, brand: { orgType: s.orgType } })),
    ),
    findFirst: vi.fn(async () => null),
  },
  user: {
    findUnique: vi.fn(async ({ where }: { where: { id: string } }) => world.orgs[where.id] ?? world.students[where.id] ?? null),
    /** The student row, optionally scoped to a roster membership. */
    findFirst: vi.fn(async ({ where }: { where: { id: string; creatorMemberships?: { some: { brandId: string } } } }) => {
      if (!world.students[where.id]) return null;
      const brandId = where.creatorMemberships?.some.brandId;
      return brandId === undefined || world.members.has(`${brandId}|${where.id}`) ? { id: where.id } : null;
    }),
  },
  brandMembership: {
    findUnique: vi.fn(async ({ where }: { where: { brandId_creatorId: { brandId: string; creatorId: string } } }) => {
      const k = where.brandId_creatorId;
      return world.members.has(`${k.brandId}|${k.creatorId}`) ? { id: "mem-1" } : null;
    }),
    /** A join's membership upsert (finishJoinOpenCampaign): adds the roster row. */
    upsert: vi.fn(async ({ where }: { where: { brandId_creatorId: { brandId: string; creatorId: string } } }) => {
      const k = where.brandId_creatorId;
      world.members.add(`${k.brandId}|${k.creatorId}`);
      return { id: "mem-1" };
    }),
  },
  campaign: {
    findFirst: vi.fn(async (args: { where: Record<string, unknown>; select?: Record<string, unknown>; include?: Record<string, unknown> }) => {
      const d = world.deals.find((x) => matchDeal(x, args.where));
      return d ? dealShape(d, args) : null;
    }),
    findMany: vi.fn(async (args: { where: Record<string, unknown>; select?: Record<string, unknown> }) =>
      world.deals.filter((x) => matchDeal(x, args.where)).map((d) => dealShape(d, args)),
    ),
    findUniqueOrThrow: vi.fn(async (args: { where: { id: string }; include?: Record<string, unknown> }) => {
      const d = world.deals.find((x) => x.id === args.where.id);
      if (!d) throw new Error("not found");
      return dealShape(d, args);
    }),
    count: vi.fn(async ({ where }: { where: Record<string, unknown> }) => world.deals.filter((x) => matchDeal(x, where)).length),
    findUnique: vi.fn(async (args: { where: { id: string }; select?: Record<string, unknown> }) => {
      const d = world.deals.find((x) => x.id === args.where.id);
      return d ? dealShape(d, args) : null;
    }),
    updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const hits = world.deals.filter((x) => matchDeal(x, where));
      for (const d of hits) {
        if (data.name !== undefined && nameTaken(d.userId, data.name, d.id)) throw P2002();
        // The partial unique index (userId, name) WHERE archivedAt IS NULL
        // also refuses an un-archive into a name an active deal now uses.
        if (data.archivedAt === null && d.archivedAt !== null && nameTaken(d.userId, data.name ?? d.name, d.id)) {
          throw P2002();
        }
        Object.assign(d, data, { updatedAt: bump() });
      }
      return { count: hits.length };
    }),
    update: vi.fn(async () => {
      throw new Error("a coach write must be a compare-and-set updateMany, never a bare update");
    }),
    create: vi.fn(async ({ data, include }: { data: Record<string, unknown>; include?: Record<string, unknown> }) => {
      const userId = data.userId as string;
      if (nameTaken(userId, data.name, null)) throw P2002();
      const d = fakeDeal({ ...data, id: nextId("deal"), userId, name: data.name as string, updatedAt: bump() });
      world.deals.push(d);
      return dealShape(d, { include });
    }),
  },
  creatorPaymentOverride: {
    findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
      const hits = world.overrides.filter((o) => matchOverride(o, where));
      return hits.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0] ?? null;
    }),
  },
  connectedAccount: {
    count: vi.fn(async ({ where }: { where: Record<string, unknown> }) => world.accounts.filter((x) => matchAccount(x, where)).length),
    findFirst: vi.fn(async ({ where, select }: { where: Record<string, unknown>; select?: Record<string, unknown> }) => {
      const a = world.accounts.find((x) => matchAccount(x, where));
      return a ? (select ? pick(a, select) : { ...a }) : null;
    }),
    findMany: vi.fn(async ({ where, select }: { where: Record<string, unknown>; select?: Record<string, unknown> }) =>
      world.accounts.filter((x) => matchAccount(x, where)).map((a) => (select ? pick(a, select) : { ...a })),
    ),
    findUnique: vi.fn(async ({ where, select }: { where: Record<string, unknown>; select?: Record<string, unknown> }) => {
      const key = where.userId_platform_platformUserId as { userId: string; platform: string; platformUserId: string } | undefined;
      const a = key
        ? world.accounts.find((x) => x.userId === key.userId && x.platform === key.platform && x.platformUserId === key.platformUserId)
        : world.accounts.find((x) => x.id === where.id);
      return a ? (select ? pick(a, select) : { ...a }) : null;
    }),
    upsert: vi.fn(async (args: { where: Record<string, unknown>; create: Record<string, unknown>; update: Record<string, unknown>; select: Record<string, unknown> }) => {
      const key = args.where.userId_platform_platformUserId as { userId: string; platform: string; platformUserId: string };
      let a = world.accounts.find((x) => x.userId === key.userId && x.platform === key.platform && x.platformUserId === key.platformUserId);
      if (a) Object.assign(a, args.update);
      else {
        a = fakeAccount({ ...(args.create as Partial<FakeAccount>), id: nextId("acc") });
        world.accounts.push(a);
      }
      return pick(a, args.select);
    }),
    updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const hits = world.accounts.filter((x) => matchAccount(x, where));
      for (const a of hits) Object.assign(a, data);
      return { count: hits.length };
    }),
  },
  notification: {
    findUnique: vi.fn(async () => null),
    create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
      world.notifications.push(data);
      return { id: `n-${world.notifications.length}` };
    }),
  },
  driveWatchFolder: { updateMany: vi.fn(async () => ({ count: 0 })) },
  $executeRaw: vi.fn(async () => 0),
  /** Row locks only (FOR UPDATE / FOR SHARE): nothing to return. */
  $queryRaw: vi.fn(async () => []),
  $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
    const run = txChain.then(() => fn(mockPrisma));
    txChain = run.catch(() => undefined);
    return run;
  }),
};

/** An in-memory checkRateLimit: the count per key, refused at `maxRequests`. */
export async function fakeCheckRateLimit(key: string, opts: { maxRequests: number; windowSec: number }) {
  const n = world.rateCounts.get(key) ?? 0;
  if (n >= opts.maxRequests) return { allowed: false, remaining: 0, retryAfterSec: opts.windowSec };
  world.rateCounts.set(key, n + 1);
  return { allowed: true, remaining: opts.maxRequests - n - 1, retryAfterSec: 0 };
}

/**
 * lib/plan's `dealCapStatus`, over the world: the student's own active personal
 * deals (the cap's count) against `world.caps`.
 */
export async function fakeDealCapStatus(userId: string) {
  const cap = world.caps[userId];
  if (!cap) return { allowed: true, plan: "MAX", limit: Infinity, count: 0, trialEnded: false };
  const count = world.deals.filter(
    (d) => d.userId === userId && d.archivedAt === null && d.masterCampaignId == null && d.brandId == null,
  ).length;
  return { allowed: count < cap.limit, plan: cap.plan, limit: cap.limit, count, trialEnded: cap.trialEnded ?? false };
}

/**
 * The standard cast: a community (org-c) with creator-1 and creator-2 on its
 * roster, a brand (org-b) creator-1 is also on, and a second community (org-c2).
 */
export function resetWorld() {
  seq = 0;
  txChain = Promise.resolve();
  world.seats = [];
  world.notifications = [];
  world.rateCounts = new Map();
  world.caps = {};
  world.overrides = [];
  world.clock = Date.parse("2026-11-03T12:00:00.000Z");
  world.orgs = {
    "org-c": { role: "BRAND", orgType: "COMMUNITY", brandName: "User Generated Motion", name: null },
    "org-c2": { role: "BRAND", orgType: "COMMUNITY", brandName: "Other Community", name: null },
    "org-b": { role: "BRAND", orgType: "BRAND", brandName: "Acme", name: null },
  };
  world.students = {
    "creator-1": { name: "Maya", email: "maya@example.com", adminRole: "ADMIN" },
    "creator-2": { name: "Sam", email: "sam@example.com", adminRole: "ADMIN" },
  };
  world.members = new Set(["org-c|creator-1", "org-b|creator-1", "org-c|creator-2"]);
  world.deals = [];
  world.accounts = [];
}
