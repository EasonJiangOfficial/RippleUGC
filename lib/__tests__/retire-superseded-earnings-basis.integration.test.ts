/**
 * MONEY REGRESSION — a reconnect must never change what a pay cycle pays.
 *
 * THE DEFECT (2026-08-20, shipped in #1380, fixed here)
 * ────────────────────────────────────────────────────
 * `retireSupersededAccounts` retired the superseded Post-for-Me row with
 * `{ disconnectedAt: new Date(), campaignId: null }`. BOTH pay paths scoped
 * the earnings basis with `connectedAccount: { campaign: { brandId },
 * disconnectedAt: null }` — so the retirement excluded every `PlatformPost`
 * that row had ever published, twice over.
 *
 * Concretely: a creator publishes videos through Post for Me during an OPEN
 * cycle, follows the reconnect banner, and the cycle then closes paying $0 for
 * real, published, viewed work.
 *
 * WHY THIS TEST IS SHAPED THE WAY IT IS
 * ────────────────────────────────────
 * The existing `lib/__tests__/pay-cycle-service.test.ts` drives
 * `vi.fn().mockResolvedValue(...)`, so the `where` clause under test is never
 * evaluated — the pay path could ignore its own filters entirely and that
 * suite would stay green. It therefore CANNOT catch this bug, which lives
 * entirely in a `where` clause.
 *
 * So this file uses an in-memory store that genuinely EVALUATES the predicates
 * the pay path builds (same idea as `lib/brand/__tests__/account-where-eval.ts`
 * and `lib/__tests__/remove-creator.integration.test.ts`), and it runs the REAL
 * `retireSupersededAccounts` against it rather than simulating the retirement.
 * It is deliberately STRICT: an unmodelled `where` key throws, because a
 * silently-ignored clause is the exact failure mode this file exists to stop.
 *
 * THE ASSERTION THAT MATTERS: pay is computed BEFORE the reconnect, the real
 * retirement then runs, pay is recomputed, and the two must be equal — through
 * the preview path AND the close path.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const BRAND = "brand-1";
const CREATOR = "creator-1";
const CAMPAIGN = "camp-1";
const CYCLE = "cycle-1";

const PERIOD_START = new Date("2026-08-01T00:00:00.000Z");
const PERIOD_END = new Date("2026-09-01T00:00:00.000Z");

// ── Store rows ─────────────────────────────────────────────────────────────

interface AccountRow {
  id: string;
  userId: string;
  platform: string;
  username: string;
  provider: string;
  platformUserId: string;
  campaignId: string | null;
  disconnectedAt: Date | null;
}

interface CampaignRow {
  id: string;
  brandId: string;
  paymentPerVideo: number;
  basePayMinViews: number;
  viewBonuses: null;
  viewBonusMode: string;
  cpmRate: null;
  cpmViewUnit: number;
  cpmCapViews: null;
  cpmTiers: null;
  cpmMode: string;
  cpmMinViews: null;
  tierEvaluationMode: string;
  viewAggregationMode: string;
  retainerEnabled: boolean;
  retainerAmount: null;
  flatRateEnabled: boolean;
  flatRateAmount: null;
}

interface ScheduledPostRow {
  id: string;
  /** The CREATOR. `computePayCycleEntryValues` groups video rows by
   *  `post.userId`, so this — not the account's userId — is what decides whose
   *  PayCycleEntry the money lands on. */
  userId: string;
  campaignId: string;
  status: string;
}

interface TargetRow {
  id: string;
  scheduledPostId: string;
  connectedAccountId: string;
  status: string;
  publishedAt: Date | null;
  platformPostId: string | null;
  viewCount: number;
}

interface PlatformPostRow {
  id: string;
  connectedAccountId: string;
  platformPostId: string;
  platform: string;
  viewCount: number;
  postedAt: Date;
  excludeFromEarnings: boolean;
  markedIrrelevantAt: Date | null;
  manualEarningsOverride: null;
  overrideSource: null;
  mediaUrl: null;
  paymentPerVideoSnapshot: number;
  basePayMinViewsSnapshot: number;
  viewBonusesSnapshot: null;
  viewBonusModeSnapshot: null;
  cpmRateSnapshot: null;
  cpmViewUnitSnapshot: null;
  cpmCapViewsSnapshot: null;
  cpmTiersSnapshot: null;
  cpmModeSnapshot: null;
  cpmMinViewsSnapshot: null;
  tierEvaluationModeSnapshot: null;
  unifiedVideoLink: null;
}

interface EntryRow {
  payCycleId: string;
  creatorId: string;
  videoCount: number;
  totalViews: number;
  totalPay: unknown;
  [k: string]: unknown;
}

const store = {
  accounts: [] as AccountRow[],
  campaigns: [] as CampaignRow[],
  scheduledPosts: [] as ScheduledPostRow[],
  targets: [] as TargetRow[],
  platformPosts: [] as PlatformPostRow[],
  entries: [] as EntryRow[],
  payCycleTotal: null as unknown,
};

// ── Strict predicate evaluation ────────────────────────────────────────────

/** Every `where` key this fake understands. An unknown key throws. */
function unknownKey(model: string, key: string): never {
  throw new Error(
    `${model}: unmodelled where key "${key}". Teach the evaluator — a ` +
      `silently-ignored clause is exactly what this fake exists to prevent.`,
  );
}

function matchDateWindow(value: Date | null, filter: { gte?: Date; lt?: Date }) {
  if (value === null) return false;
  if (filter.gte && value < filter.gte) return false;
  if (filter.lt && value >= filter.lt) return false;
  return true;
}

function campaignOf(account: AccountRow): CampaignRow | null {
  if (account.campaignId === null) return null;
  return store.campaigns.find((c) => c.id === account.campaignId) ?? null;
}

/**
 * Does `account` satisfy a `connectedAccount: {...}` relation filter?
 *
 * Mirrors the Prisma semantics that make this bug possible: `{ campaign: {...} }`
 * traverses a to-one relation, so a row whose `campaignId` FK is NULL can never
 * match — which is precisely how `campaignId: null` erased the earnings basis.
 */
function accountMatches(account: AccountRow, filter: Record<string, unknown>) {
  for (const [key, value] of Object.entries(filter)) {
    if (key === "campaign") {
      const campaign = campaignOf(account);
      if (campaign === null) return false; // NULL FK never matches. The bug.
      const sub = value as { brandId?: string };
      if (sub.brandId !== undefined && campaign.brandId !== sub.brandId) return false;
    } else if (key === "disconnectedAt") {
      if (value === null) {
        if (account.disconnectedAt !== null) return false;
      } else {
        unknownKey("connectedAccount", `disconnectedAt=${JSON.stringify(value)}`);
      }
    } else if (key === "userId") {
      const sub = value as { in?: string[] } | string;
      if (typeof sub === "string") {
        if (account.userId !== sub) return false;
      } else if (sub.in && !sub.in.includes(account.userId)) return false;
    } else if (key === "campaignId") {
      // The raw FK, as the one-per-platform 409 guard filters on it. Distinct
      // from the `campaign` relation above: a NULL FK matches `campaignId:
      // null` here, but can never satisfy a `campaign: {...}` traversal.
      const sub = value as { in?: string[] } | string | null;
      if (sub === null) {
        if (account.campaignId !== null) return false;
      } else if (typeof sub === "string") {
        if (account.campaignId !== sub) return false;
      } else if (sub.in && (account.campaignId === null || !sub.in.includes(account.campaignId))) {
        return false;
      }
    } else if (key === "accessToken") {
      // sameRailWhere. Every fixture here is an API-rail (OAuth) row.
      const token = (account as { accessToken?: string }).accessToken ?? "enc";
      if (value === "") {
        if (token !== "") return false;
      } else if ((value as { not?: string }).not === "") {
        if (token === "") return false;
      } else {
        unknownKey("connectedAccount", `accessToken=${JSON.stringify(value)}`);
      }
    } else if (key === "platform") {
      if (account.platform !== value) return false;
    } else if (key === "provider") {
      const sub = value as { not?: string };
      if (sub.not !== undefined && account.provider === sub.not) return false;
    } else if (key === "id") {
      const sub = value as { not?: string; in?: string[] } | string;
      if (typeof sub === "string") {
        if (account.id !== sub) return false;
      } else {
        if (sub.not !== undefined && account.id === sub.not) return false;
        if (sub.in !== undefined && !sub.in.includes(account.id)) return false;
      }
    } else {
      unknownKey("connectedAccount", key);
    }
  }
  return true;
}

function accountById(id: string) {
  const a = store.accounts.find((x) => x.id === id);
  if (!a) throw new Error(`no account ${id}`);
  return a;
}

function targetMatches(target: TargetRow, filter: Record<string, unknown>) {
  for (const [key, value] of Object.entries(filter)) {
    if (key === "connectedAccount") {
      if (!accountMatches(accountById(target.connectedAccountId), value as Record<string, unknown>))
        return false;
    } else if (key === "publishedAt") {
      if (value === null) {
        if (target.publishedAt !== null) return false;
      } else if (!matchDateWindow(target.publishedAt, value as { gte: Date; lt: Date })) {
        return false;
      }
    } else if (key === "status") {
      if (target.status !== value) return false;
    } else if (key === "platformPostId") {
      if (value === null && target.platformPostId !== null) return false;
    } else if (key === "connectedAccountId") {
      const sub = value as { in?: string[] } | string;
      if (typeof sub === "string") {
        if (target.connectedAccountId !== sub) return false;
      } else if (sub.in && !sub.in.includes(target.connectedAccountId)) return false;
    } else if (key === "scheduledPostId") {
      const sub = value as { in?: string[] } | string;
      if (typeof sub === "string") {
        if (target.scheduledPostId !== sub) return false;
      } else if (sub.in && !sub.in.includes(target.scheduledPostId)) return false;
    } else if (key === "scheduledPost") {
      const parent = store.scheduledPosts.find((p) => p.id === target.scheduledPostId);
      const sub = value as { status?: string };
      if (sub.status !== undefined && parent?.status !== sub.status) return false;
    } else if (key === "id") {
      const sub = value as { in: string[] };
      if (!sub.in.includes(target.id)) return false;
    } else {
      unknownKey("postTarget", key);
    }
  }
  return true;
}

// ── The fake client ────────────────────────────────────────────────────────

/**
 * `vi.mock` is hoisted above every `const` in this file, so the factory cannot
 * close over `fakePrisma` directly (TDZ). The holder is created by `vi.hoisted`
 * — which DOES run first — and the mocked module exposes `prisma` as a getter,
 * so the binding resolves at CALL time, by which point the fake is assigned.
 */
const holder = vi.hoisted(() => ({ client: null as unknown }));

vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return holder.client;
  },
}));

const fakePrisma = {
  payCycle: {
    findUnique: async ({ where }: { where: { id: string } }) => {
      if (where.id !== CYCLE) return null;
      const campaign = store.campaigns.find((c) => c.id === CAMPAIGN)!;
      return {
        id: CYCLE,
        brandId: BRAND,
        campaignId: CAMPAIGN,
        periodStart: PERIOD_START,
        periodEnd: PERIOD_END,
        status: "OPEN",
        campaign,
      };
    },
    update: async ({ data }: { data: { totalAmount: unknown } }) => {
      store.payCycleTotal = data.totalAmount;
      return {};
    },
  },

  scheduledPost: {
    findMany: async ({ where, include }: any) => {
      const rows = store.scheduledPosts.filter((post) => {
        for (const [key, value] of Object.entries(where)) {
          if (key === "campaign") {
            const c = store.campaigns.find((x) => x.id === post.campaignId);
            if (!c || c.brandId !== (value as { brandId: string }).brandId) return false;
          } else if (key === "status") {
            if (!(value as { in: string[] }).in.includes(post.status)) return false;
          } else if (key === "targets") {
            const some = (value as { some: Record<string, unknown> }).some;
            const hit = store.targets.some(
              (t) => t.scheduledPostId === post.id && targetMatches(t, some),
            );
            if (!hit) return false;
          } else {
            unknownKey("scheduledPost", key);
          }
        }
        return true;
      });

      const targetWhere = include?.targets?.where as Record<string, unknown> | undefined;
      return rows.map((post) => ({
        ...post,
        campaign: store.campaigns.find((c) => c.id === post.campaignId)!,
        targets: store.targets.filter(
          (t) =>
            t.scheduledPostId === post.id &&
            (!targetWhere || targetMatches(t, targetWhere)),
        ),
      }));
    },
  },

  platformPost: {
    findMany: async ({ where }: any) => {
      return store.platformPosts.filter((pp) => {
        for (const [key, value] of Object.entries(where)) {
          if (key === "connectedAccount") {
            if (!accountMatches(accountById(pp.connectedAccountId), value as Record<string, unknown>))
              return false;
          } else if (key === "OR") {
            const keys = value as Array<{ connectedAccountId: string; platformPostId: string }>;
            if (
              !keys.some(
                (k) =>
                  k.connectedAccountId === pp.connectedAccountId &&
                  k.platformPostId === pp.platformPostId,
              )
            )
              return false;
          } else if (key === "postedAt") {
            if (!matchDateWindow(pp.postedAt, value as { gte: Date; lt: Date })) return false;
          } else {
            unknownKey("platformPost", key);
          }
        }
        return true;
      });
    },
  },

  connectedAccount: {
    findMany: async ({ where }: any) =>
      store.accounts.filter((a) => accountMatches(a, where)),
    update: async ({ where, data }: any) => {
      Object.assign(accountById(where.id), data);
      return {};
    },
    updateMany: async ({ where, data }: any) => {
      const hit = store.accounts.filter((a) => accountMatches(a, where));
      hit.forEach((a) => Object.assign(a, data));
      return { count: hit.length };
    },
  },

  postTarget: {
    findMany: async ({ where }: any) => store.targets.filter((t) => targetMatches(t, where)),
    updateMany: async ({ where, data }: any) => {
      const hit = store.targets.filter((t) => targetMatches(t, where));
      hit.forEach((t) => Object.assign(t, data));
      return { count: hit.length };
    },
  },

  payCycleEntry: {
    deleteMany: async ({ where }: any) => {
      const notIn: string[] = where.creatorId.notIn;
      store.entries = store.entries.filter(
        (e) => e.payCycleId !== where.payCycleId || !notIn.every((id) => id !== e.creatorId),
      );
      return {};
    },
    upsert: async ({ where, update, create }: any) => {
      const key = where.payCycleId_creatorId;
      const existing = store.entries.find(
        (e) => e.payCycleId === key.payCycleId && e.creatorId === key.creatorId,
      );
      if (existing) Object.assign(existing, update);
      else store.entries.push({ ...create });
      return {};
    },
    aggregate: async ({ where }: any) => {
      const rows = store.entries.filter((e) => e.payCycleId === where.payCycleId);
      if (rows.length === 0) return { _sum: { totalPay: null } };
      return {
        _sum: {
          totalPay: rows.reduce(
            (acc: any, r) => acc.add(r.totalPay as any),
            new PrismaNS.Decimal(0),
          ),
        },
      };
    },
  },
};

holder.client = fakePrisma;

import { Prisma as PrismaNS } from "@prisma/client";
import {
  calculatePayCycleEntries,
  computePreviewPayCycleEntries,
} from "@/lib/pay-cycle-service";
import { retireSupersededAccounts } from "@/lib/accounts/retire-superseded";

// ── Fixture ────────────────────────────────────────────────────────────────

// Direction flipped 2026-08-24: the owner cancelled Outstand, so the row a
// reconnect supersedes is the OUTSTAND one and the survivor is POST_FOR_ME.
// A retired provider can never be the survivor (lib/providers/types.ts), so a
// fixture facing the old way pins a rule the code no longer has. What this
// file actually tests — that retiring a row never changes what the open cycle
// pays — is direction-independent.
const OLD_ACCOUNT = "acct-outstand-old";
const SURVIVOR_ACCOUNT = "acct-pfm-new";

/** $25/video, 3 published videos, 300k views — no bonuses, no CPM, no lanes. */
const PER_VIDEO = 25;
const VIDEO_COUNT = 3;
const VIEWS_EACH = 100_000;
const EXPECTED_PAY = PER_VIDEO * VIDEO_COUNT; // 75

function seed() {
  store.accounts = [
    {
      id: OLD_ACCOUNT,
      userId: CREATOR,
      platform: "INSTAGRAM",
      username: "writingwitheason",
      provider: "OUTSTAND",
      platformUserId: "28233288879639",
      campaignId: CAMPAIGN,
      disconnectedAt: null,
    },
  ];
  store.campaigns = [
    {
      id: CAMPAIGN,
      brandId: BRAND,
      paymentPerVideo: PER_VIDEO,
      basePayMinViews: 0,
      viewBonuses: null,
      viewBonusMode: "HIGHEST",
      cpmRate: null,
      cpmViewUnit: 1000,
      cpmCapViews: null,
      cpmTiers: null,
      cpmMode: "ADD",
      cpmMinViews: null,
      tierEvaluationMode: "PER_VIDEO",
      viewAggregationMode: "PER_PLATFORM",
      retainerEnabled: false,
      retainerAmount: null,
      flatRateEnabled: false,
      flatRateAmount: null,
    },
  ];
  store.scheduledPosts = [];
  store.targets = [];
  store.platformPosts = [];
  store.entries = [];
  store.payCycleTotal = null;

  for (let i = 0; i < VIDEO_COUNT; i++) {
    const postedAt = new Date(`2026-08-0${i + 2}T12:00:00.000Z`);
    store.scheduledPosts.push({
      id: `sp-${i}`,
      userId: CREATOR,
      campaignId: CAMPAIGN,
      status: "PUBLISHED",
    });
    store.targets.push({
      id: `tgt-${i}`,
      scheduledPostId: `sp-${i}`,
      connectedAccountId: OLD_ACCOUNT,
      status: "PUBLISHED",
      publishedAt: postedAt,
      platformPostId: `ig-${i}`,
      viewCount: VIEWS_EACH,
    });
    store.platformPosts.push({
      id: `pp-${i}`,
      connectedAccountId: OLD_ACCOUNT,
      platformPostId: `ig-${i}`,
      platform: "INSTAGRAM",
      viewCount: VIEWS_EACH,
      postedAt,
      excludeFromEarnings: false,
      markedIrrelevantAt: null,
      manualEarningsOverride: null,
      overrideSource: null,
      mediaUrl: null,
      paymentPerVideoSnapshot: PER_VIDEO,
      basePayMinViewsSnapshot: 0,
      viewBonusesSnapshot: null,
      viewBonusModeSnapshot: null,
      cpmRateSnapshot: null,
      cpmViewUnitSnapshot: null,
      cpmCapViewsSnapshot: null,
      cpmTiersSnapshot: null,
      cpmModeSnapshot: null,
      cpmMinViewsSnapshot: null,
      tierEvaluationModeSnapshot: null,
      unifiedVideoLink: null,
    });
  }
}

/** The creator reconnects through Post for Me — the webhook inserts a NEW row. */
function connectSurvivor(): void {
  store.accounts.push({
    id: SURVIVOR_ACCOUNT,
    userId: CREATOR,
    platform: "INSTAGRAM",
    // Same handle. Cross-provider ids differ — that is why the upsert misses.
    username: "writingwitheason",
    provider: "POST_FOR_ME",
    platformUserId: "17841426004801",
    campaignId: null,
    disconnectedAt: null,
  });
}

function survivor() {
  const a = accountById(SURVIVOR_ACCOUNT);
  return {
    id: a.id,
    userId: a.userId,
    platform: a.platform,
    username: a.username,
    provider: a.provider,
    platformUserId: a.platformUserId,
    campaignId: a.campaignId,
  };
}

async function previewPay(): Promise<number> {
  const rows = await computePreviewPayCycleEntries(CYCLE);
  const mine = rows.find((r) => r.creatorId === CREATOR);
  return mine ? mine.totalPay.toNumber() : 0;
}

async function closePay(): Promise<number> {
  store.entries = [];
  await calculatePayCycleEntries(CYCLE);
  const entry = store.entries.find((e) => e.creatorId === CREATOR);
  return entry ? (entry.totalPay as PrismaNS.Decimal).toNumber() : 0;
}

describe("a reconnect never changes what the open cycle pays", () => {
  beforeEach(() => {
    seed();
  });

  it("pays the same amount after the reconnect as before it (preview AND close)", async () => {
    // ── BEFORE: the creator's 3 published videos are in the basis.
    const previewBefore = await previewPay();
    const closeBefore = await closePay();
    expect(previewBefore).toBe(EXPECTED_PAY);
    expect(closeBefore).toBe(EXPECTED_PAY);

    // ── THE RECONNECT: the creator follows the banner. The real retirement
    // runs — not a simulation of it.
    connectSurvivor();
    const result = await retireSupersededAccounts(survivor(), fakePrisma as never);
    expect(result.retiredAccountIds).toEqual([OLD_ACCOUNT]);
    expect(accountById(OLD_ACCOUNT).disconnectedAt).not.toBeNull();

    // ── AFTER: the same money, to the cent. This is the whole point.
    expect(await previewPay()).toBe(closeBefore);
    expect(await closePay()).toBe(closeBefore);
    expect(store.payCycleTotal).toBeInstanceOf(PrismaNS.Decimal);
    expect((store.payCycleTotal as PrismaNS.Decimal).toNumber()).toBe(EXPECTED_PAY);
  });

  it("keeps the retired row's video count and views in the cycle, not just the total", async () => {
    connectSurvivor();
    await retireSupersededAccounts(survivor(), fakePrisma as never);
    await closePay();

    const entry = store.entries.find((e) => e.creatorId === CREATOR);
    expect(entry).toBeDefined();
    expect(entry!.videoCount).toBe(VIDEO_COUNT);
    expect(entry!.totalViews).toBe(VIDEO_COUNT * VIEWS_EACH);
  });

  it("keeps the campaign link on the retired row — the earnings basis depends on it", async () => {
    connectSurvivor();
    await retireSupersededAccounts(survivor(), fakePrisma as never);

    // The link is what says "this history is that campaign's work". Nulling it
    // is what made computePayCycleEntryValues stop seeing the posts at all.
    expect(accountById(OLD_ACCOUNT).campaignId).toBe(CAMPAIGN);
  });

  it("does NOT reappear as a live/selectable account once retired", async () => {
    connectSurvivor();
    await retireSupersededAccounts(survivor(), fakePrisma as never);

    // Every live-account read in the app filters `disconnectedAt: null`. The
    // retired row must fall out of ALL of them even though it kept its
    // campaignId — that is the property the retirement exists for (one handle
    // must not render twice, one card "Active" and one "Reconnect").

    // 1. The accounts surface / campaign picker: this user's live accounts.
    const live = await fakePrisma.connectedAccount.findMany({
      where: { userId: CREATOR, disconnectedAt: null },
    });
    expect(live.map((a) => a.id)).toEqual([SURVIVOR_ACCOUNT]);

    // 2. The "one campaign holds one account per platform" 409 guard,
    //    app/api/accounts/[id]/route.ts:64-68 — verbatim predicate shape.
    //    A retired row that kept its campaignId must NOT occupy the slot.
    const slotConflict = await fakePrisma.connectedAccount.findMany({
      where: {
        campaignId: CAMPAIGN,
        platform: "INSTAGRAM",
        disconnectedAt: null,
      } as never,
    });
    expect(slotConflict.map((a) => a.id)).not.toContain(OLD_ACCOUNT);

    // 3. Accounts on this campaign, live only.
    const campaignAccounts = await fakePrisma.connectedAccount.findMany({
      where: { campaign: { brandId: BRAND }, disconnectedAt: null },
    });
    expect(campaignAccounts.map((a) => a.id)).toEqual([SURVIVOR_ACCOUNT]);
  });

  it("a creator REMOVED from the campaign still stops paying (the exclusion lever survives)", async () => {
    // Dropping the `disconnectedAt` filter must not make the pay basis
    // unbounded. `lib/remove-creator.ts` nulls `campaignId`, and THAT is what
    // legitimately removes a creator's posts from the brand's cycle.
    accountById(OLD_ACCOUNT).campaignId = null;

    expect(await previewPay()).toBe(0);
    expect(await closePay()).toBe(0);
  });
});
