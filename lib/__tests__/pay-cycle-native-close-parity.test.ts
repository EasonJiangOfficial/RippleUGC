/**
 * MONEY SEAM — pay native posts at close (parity + native inclusion).
 *
 * The bug this closes: the live-owed PREVIEW counted every PlatformPost on a
 * campaign-attached account (native / PFM-feed-synced posts INCLUDED), while the
 * authoritative close (`calculatePayCycleEntries`) read ONLY ScheduledPost
 * targets — so a native-only creator saw an owed amount in the preview that the
 * close never paid. The fix makes BOTH paths read the SAME shared selector
 * (`selectEligiblePayCyclePosts`) and the SAME breakdown helper, so they agree
 * BY CONSTRUCTION.
 *
 * These tests seed `prisma.platformPost.findMany` (the shared selector's read)
 * and drive BOTH the preview (`calculateLivePayCycleOwedEntries`) and the close
 * (`calculatePayCycleEntries`) against the identical rows, asserting exact
 * equality — plus the native-only, dedup, exclusion, scope, zero-view and
 * empty-cycle cases from the orchestrator test plan (a)–(i).
 *
 * Mutation-smoke target: reverting the close to a ScheduledPost-targets-only
 * read (scheduledPost.findMany is mocked to [] here) makes tests (a) and (b) go
 * RED — the native creator's close entry vanishes and the totals diverge.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  payCycle: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
  payCycleEntry: {
    upsert: vi.fn(),
    deleteMany: vi.fn(),
    aggregate: vi.fn(),
  },
  // Seeded to [] so a mutation that reverts the close to a ScheduledPost read
  // pays nobody (proving the native creator vanishes), rather than throwing.
  scheduledPost: {
    findMany: vi.fn(),
  },
  platformPost: {
    findMany: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import {
  calculateLivePayCycleOwedEntries,
  calculatePayCycleEntries,
} from "@/lib/pay-cycle-service";
import type { VideoEarningsCampaign } from "@/lib/video-earnings";
import { Prisma } from "@prisma/client";

// ── Helpers ──────────────────────────────────────────────────────────────────

function money(value: unknown): number {
  if (value instanceof Prisma.Decimal) return value.toNumber();
  if (typeof value === "number") return value;
  throw new Error(`Expected a Decimal or number, got ${typeof value}`);
}

const BRAND_ID = "brand-1";
const PERIOD_START = new Date("2026-01-01T00:00:00.000Z");
const PERIOD_END = new Date("2026-01-07T00:00:00.000Z");
const IN_WINDOW = new Date("2026-01-03T00:00:00.000Z");

interface CampaignOverrides {
  paymentPerVideo?: number | null;
  basePayMinViews?: number;
  viewBonuses?: Array<{ views: number; bonus: number }> | null;
  viewBonusMode?: string;
  cpmRate?: number | null;
  cpmViewUnit?: number;
  cpmCapViews?: number | null;
  cpmTiers?: unknown;
  cpmMode?: string;
  cpmMinViews?: number | null;
  tierEvaluationMode?: string;
}

// The pay-cycle campaign columns are Prisma.Decimal (paymentPerVideo, cpmRate)
// and Prisma.JsonValue (viewBonuses, cpmTiers); tests pass plain numbers/arrays
// for readability, so coerce here to the VideoEarningsCampaign type the
// production code requires.
function makeCampaign(overrides: CampaignOverrides = {}): VideoEarningsCampaign {
  return {
    paymentPerVideo:
      overrides.paymentPerVideo === undefined
        ? new Prisma.Decimal(25)
        : overrides.paymentPerVideo === null
          ? null
          : new Prisma.Decimal(overrides.paymentPerVideo),
    basePayMinViews: overrides.basePayMinViews ?? 0,
    viewBonuses: (overrides.viewBonuses ?? null) as Prisma.JsonValue,
    viewBonusMode: overrides.viewBonusMode ?? "REPLACE",
    cpmRate:
      overrides.cpmRate == null ? null : new Prisma.Decimal(overrides.cpmRate),
    cpmViewUnit: overrides.cpmViewUnit ?? 1000,
    cpmCapViews: overrides.cpmCapViews ?? null,
    cpmTiers: (overrides.cpmTiers ?? null) as Prisma.JsonValue,
    cpmMode: overrides.cpmMode ?? "ADD",
    cpmMinViews: overrides.cpmMinViews ?? null,
    tierEvaluationMode: overrides.tierEvaluationMode ?? "PER_VIDEO",
  };
}

let _seq = 0;
function nextId(): string {
  _seq += 1;
  return `pp-${_seq}`;
}

/**
 * One PlatformPost row exactly as `selectEligiblePayCyclePosts` selects it. A
 * "native" post and a "scheduled-origin" post are DATA-IDENTICAL here — the only
 * historical difference was whether the close could see them, which is exactly
 * what this fix erases.
 */
function ppRow(
  userId: string,
  viewCount: number,
  opts: {
    id?: string;
    platform?: string;
    postedAt?: Date;
    excludeFromEarnings?: boolean;
    markedIrrelevantAt?: Date | null;
    manualEarningsOverride?: number | null;
    overrideSource?: string | null;
    unifiedVideoId?: string | null;
    paymentPerVideoSnapshot?: number | null;
    basePayMinViewsSnapshot?: number;
    viewBonusesSnapshot?: unknown;
    viewBonusModeSnapshot?: string;
    campaign?: Record<string, unknown> | null;
  } = {},
) {
  return {
    id: opts.id ?? nextId(),
    platform: opts.platform ?? "instagram",
    viewCount,
    mediaUrl: null,
    postedAt: opts.postedAt ?? IN_WINDOW,
    excludeFromEarnings: opts.excludeFromEarnings ?? false,
    markedIrrelevantAt: opts.markedIrrelevantAt ?? null,
    paymentPerVideoSnapshot: opts.paymentPerVideoSnapshot ?? null,
    basePayMinViewsSnapshot: opts.basePayMinViewsSnapshot ?? 0,
    viewBonusesSnapshot: opts.viewBonusesSnapshot ?? null,
    viewBonusModeSnapshot: opts.viewBonusModeSnapshot ?? "REPLACE",
    cpmRateSnapshot: null,
    cpmViewUnitSnapshot: 1000,
    cpmCapViewsSnapshot: null,
    cpmTiersSnapshot: null,
    cpmModeSnapshot: "ADD",
    cpmMinViewsSnapshot: null,
    tierEvaluationModeSnapshot: "PER_VIDEO",
    manualEarningsOverride:
      opts.manualEarningsOverride != null
        ? new Prisma.Decimal(opts.manualEarningsOverride)
        : null,
    overrideSource: opts.overrideSource ?? null,
    unifiedVideoLink: opts.unifiedVideoId
      ? { unifiedVideoId: opts.unifiedVideoId }
      : null,
    connectedAccount: { userId, campaign: opts.campaign ?? null },
  };
}

/** Capture the entries the close persists, keyed by creatorId. */
interface CapturedEntry {
  videoCount: number;
  totalViews: number;
  basePay: number;
  bonusPay: number;
  cpmPay: number;
  totalPay: number;
}

function installCloseCapture(): Map<string, CapturedEntry> {
  const captured = new Map<string, CapturedEntry>();
  mockPrisma.payCycleEntry.upsert.mockImplementation(
    async (args: { create: Record<string, unknown> }) => {
      const c = args.create;
      captured.set(String(c.creatorId), {
        videoCount: Number(c.videoCount),
        totalViews: Number(c.totalViews),
        basePay: money(c.basePay),
        bonusPay: money(c.bonusPay),
        cpmPay: money(c.cpmPay),
        totalPay: money(c.totalPay),
      });
      return {};
    },
  );
  mockPrisma.payCycleEntry.aggregate.mockImplementation(async () => {
    let sum = new Prisma.Decimal(0);
    for (const v of captured.values()) sum = sum.plus(new Prisma.Decimal(v.totalPay));
    return { _sum: { totalPay: sum } };
  });
  return captured;
}

function seedCycle(campaign: VideoEarningsCampaign = makeCampaign()) {
  mockPrisma.payCycle.findUnique.mockResolvedValue({
    id: "pc-1",
    campaignId: "camp-1",
    brandId: BRAND_ID,
    periodStart: PERIOD_START,
    periodEnd: PERIOD_END,
    campaign,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.payCycleEntry.deleteMany.mockResolvedValue({ count: 0 });
  mockPrisma.payCycleEntry.upsert.mockResolvedValue({});
  mockPrisma.payCycleEntry.aggregate.mockResolvedValue({
    _sum: { totalPay: new Prisma.Decimal(0) },
  });
  mockPrisma.payCycle.update.mockResolvedValue({});
  mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
});

// ── (a) EQUALITY INVARIANT ────────────────────────────────────────────────────

describe("(a) equality invariant — preview totals === close entry totals", () => {
  it("identical creators & amounts for a mix of native, scheduled-origin, excluded and irrelevant posts", async () => {
    const campaign = makeCampaign({
      paymentPerVideo: 25,
      viewBonuses: [{ views: 1000, bonus: 40 }],
      viewBonusMode: "ADD",
      basePayMinViews: 0,
    });
    const rows = [
      // creator-A: two native posts (would have had NO ScheduledPost)
      ppRow("creator-A", 1500),
      ppRow("creator-A", 500),
      // creator-B: one "scheduled-origin" post (data-identical to a native one)
      ppRow("creator-B", 3000),
      // creator-C: one paid + one excluded (excluded pays 0, out of aggregate)
      ppRow("creator-C", 2000),
      ppRow("creator-C", 9000, { excludeFromEarnings: true }),
      // creator-D: one marked-irrelevant only → 0, but present in preview
      ppRow("creator-D", 4000, { markedIrrelevantAt: new Date("2026-01-04") }),
    ];
    mockPrisma.platformPost.findMany.mockResolvedValue(rows);
    seedCycle(campaign);
    const captured = installCloseCapture();

    const preview = await calculateLivePayCycleOwedEntries({
      brandId: BRAND_ID,
      periodStart: PERIOD_START,
      periodEnd: PERIOD_END,
      campaign,
    });
    await calculatePayCycleEntries("pc-1");

    // Same creator set.
    expect(new Set(captured.keys())).toEqual(new Set(preview.keys()));
    // Same amounts, line by line.
    for (const [creatorId, prev] of preview) {
      const close = captured.get(creatorId);
      expect(close, `close missing ${creatorId}`).toBeDefined();
      expect(close!.totalPay).toBe(prev.totalPay);
      expect(close!.basePay).toBe(prev.basePay);
      expect(close!.bonusPay).toBe(prev.bonusPay);
      expect(close!.cpmPay).toBe(prev.cpmPay);
      expect(close!.videoCount).toBe(prev.videoCount);
      expect(close!.totalViews).toBe(prev.totalViews);
    }

    // Concrete anchors so the equality isn't vacuously "both empty/wrong".
    // creator-A: 2 videos × $25 base + $40 bonus (2000 views ≥ 1000, ADD) = 90.
    expect(captured.get("creator-A")!.totalPay).toBe(90);
    expect(captured.get("creator-A")!.videoCount).toBe(2);
    // creator-B: 1 × $25 + $40 (3000 ≥ 1000) = 65.
    expect(captured.get("creator-B")!.totalPay).toBe(65);
    // creator-C: excluded video pays 0, only the 2000-view video → 25 + 40 = 65.
    expect(captured.get("creator-C")!.totalPay).toBe(65);
    expect(captured.get("creator-C")!.videoCount).toBe(1);
    expect(captured.get("creator-C")!.totalViews).toBe(2000);
    // creator-D: only marked-irrelevant → 0.
    expect(captured.get("creator-D")!.totalPay).toBe(0);
    expect(captured.get("creator-D")!.videoCount).toBe(0);
  });
});

// ── (b) native-ONLY creator receives a close entry (RED on pre-fix code) ──────

describe("(b) native-only creator (zero ScheduledPosts) is PAID at close", () => {
  it("mints a close entry for a creator whose only content is native PlatformPosts", async () => {
    const campaign = makeCampaign({ paymentPerVideo: 30, basePayMinViews: 0 });
    // scheduledPost.findMany stays [] — this creator has NO ScheduledPost.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      ppRow("native-creator", 1200),
      ppRow("native-creator", 800),
    ]);
    seedCycle(campaign);
    const captured = installCloseCapture();

    await calculatePayCycleEntries("pc-1");

    const entry = captured.get("native-creator");
    expect(entry, "native-only creator must receive a close entry").toBeDefined();
    expect(entry!.videoCount).toBe(2);
    expect(entry!.totalViews).toBe(2000);
    // 2 videos × $30, no bonus configured → $60.
    expect(entry!.totalPay).toBe(60);
    expect(entry!.basePay).toBe(60);

    // totalAmount written from the persisted set must equal what will be paid.
    const updateArg = mockPrisma.payCycle.update.mock.calls[0][0];
    expect(money(updateArg.data.totalAmount)).toBe(60);
  });

  it("native-only creator matches the preview exactly (the owed amount is now real)", async () => {
    const campaign = makeCampaign({ paymentPerVideo: 30, basePayMinViews: 0 });
    mockPrisma.platformPost.findMany.mockResolvedValue([
      ppRow("native-creator", 1200),
      ppRow("native-creator", 800),
    ]);
    seedCycle(campaign);
    const captured = installCloseCapture();

    const preview = await calculateLivePayCycleOwedEntries({
      brandId: BRAND_ID,
      periodStart: PERIOD_START,
      periodEnd: PERIOD_END,
      campaign,
    });
    await calculatePayCycleEntries("pc-1");

    expect(preview.get("native-creator")!.totalPay).toBe(60);
    expect(captured.get("native-creator")!.totalPay).toBe(60);
  });
});

// ── (c) a post reachable both ways counts ONCE (exact amount) ─────────────────

describe("(c) dedup — a post is counted exactly once at close", () => {
  it("a single PlatformPost (scheduled+published origin) pays base pay ONCE, not twice", async () => {
    const campaign = makeCampaign({ paymentPerVideo: 50, basePayMinViews: 0 });
    mockPrisma.platformPost.findMany.mockResolvedValue([ppRow("creator-1", 1000)]);
    seedCycle(campaign);
    const captured = installCloseCapture();

    await calculatePayCycleEntries("pc-1");

    const e = captured.get("creator-1")!;
    expect(e.videoCount).toBe(1);
    expect(e.basePay).toBe(50); // paid once, not 100
    expect(e.totalPay).toBe(50);
  });

  it("cross-platform matched video (shared unifiedVideoId) pays ONCE on its best platform", async () => {
    // Same underlying video on IG + TikTok, linked by the matcher → one video.
    const campaign = makeCampaign({
      paymentPerVideo: 20,
      viewBonuses: [{ views: 2000, bonus: 50 }], // only if views SUMMED (wrong)
      viewBonusMode: "ADD",
      basePayMinViews: 0,
    });
    mockPrisma.platformPost.findMany.mockResolvedValue([
      ppRow("creator-1", 1000, { platform: "instagram", unifiedVideoId: "uv-1" }),
      ppRow("creator-1", 1200, { platform: "tiktok", unifiedVideoId: "uv-1" }),
    ]);
    seedCycle(campaign);
    const captured = installCloseCapture();

    await calculatePayCycleEntries("pc-1");

    const e = captured.get("creator-1")!;
    expect(e.videoCount).toBe(1); // ONE video, not two
    expect(e.totalViews).toBe(1200); // best platform, not 2200
    expect(e.basePay).toBe(20); // base paid once, not 40
    expect(e.bonusPay).toBe(0); // 1200 < 2000 → no tier (not summed to 2200)
    expect(e.totalPay).toBe(20);
  });
});

// ── (d) excluded / irrelevant posts pay ZERO in BOTH paths ────────────────────

describe("(d) excludeFromEarnings & markedIrrelevantAt pay $0 in preview AND close", () => {
  it("excludeFromEarnings=true → $0 and out of the bonus aggregate, both paths", async () => {
    const campaign = makeCampaign({
      paymentPerVideo: 25,
      viewBonuses: [{ views: 100, bonus: 999 }],
      viewBonusMode: "ADD",
    });
    mockPrisma.platformPost.findMany.mockResolvedValue([
      ppRow("creator-1", 50_000, { excludeFromEarnings: true }),
    ]);
    seedCycle(campaign);
    const captured = installCloseCapture();

    const preview = await calculateLivePayCycleOwedEntries({
      brandId: BRAND_ID,
      periodStart: PERIOD_START,
      periodEnd: PERIOD_END,
      campaign,
    });
    await calculatePayCycleEntries("pc-1");

    expect(preview.get("creator-1")!.totalPay).toBe(0);
    expect(captured.get("creator-1")!.totalPay).toBe(0);
    expect(captured.get("creator-1")!.videoCount).toBe(0);
    expect(captured.get("creator-1")!.totalViews).toBe(0);
  });

  it("markedIrrelevantAt set → $0 and out of the aggregate, both paths", async () => {
    const campaign = makeCampaign({
      paymentPerVideo: 25,
      viewBonuses: [{ views: 100, bonus: 999 }],
      viewBonusMode: "ADD",
    });
    mockPrisma.platformPost.findMany.mockResolvedValue([
      ppRow("creator-1", 50_000, { markedIrrelevantAt: new Date("2026-01-04") }),
    ]);
    seedCycle(campaign);
    const captured = installCloseCapture();

    const preview = await calculateLivePayCycleOwedEntries({
      brandId: BRAND_ID,
      periodStart: PERIOD_START,
      periodEnd: PERIOD_END,
      campaign,
    });
    await calculatePayCycleEntries("pc-1");

    expect(preview.get("creator-1")!.totalPay).toBe(0);
    expect(captured.get("creator-1")!.totalPay).toBe(0);
    expect(captured.get("creator-1")!.videoCount).toBe(0);
  });
});

// ── (e) cross-org / cross-campaign scope: identical WHERE on both paths ────────

describe("(e) scope selector — both paths query the SAME brand/attachment filter", () => {
  it("both preview and close scope to connectedAccount.campaign.brandId + disconnectedAt:null + postedAt window", async () => {
    const campaign = makeCampaign();
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    seedCycle(campaign);
    installCloseCapture();

    await calculateLivePayCycleOwedEntries({
      brandId: BRAND_ID,
      periodStart: PERIOD_START,
      periodEnd: PERIOD_END,
      campaign,
    });
    await calculatePayCycleEntries("pc-1");

    const calls = mockPrisma.platformPost.findMany.mock.calls;
    expect(calls.length).toBe(2);
    const [previewArgs, closeArgs] = calls.map((c) => c[0]);

    // The attachment + detachment filter is IDENTICAL on both paths — a post on
    // an account attached to a DIFFERENT brand's campaign is excluded by the
    // connectedAccount.campaign.brandId predicate, and a detached account
    // (disconnectedAt != null) never enters either path.
    for (const args of [previewArgs, closeArgs]) {
      expect(args.where.connectedAccount.campaign).toEqual({ brandId: BRAND_ID });
      expect(args.where.connectedAccount.disconnectedAt).toBeNull();
      expect(args.where.postedAt).toEqual({ gte: PERIOD_START, lt: PERIOD_END });
    }
    // And the two WHERE clauses are structurally equal (no divergence possible).
    expect(closeArgs.where).toEqual(previewArgs.where);
  });

  it("empty creatorIds short-circuits to no posts (roster preview edge)", async () => {
    const campaign = makeCampaign();
    const preview = await calculateLivePayCycleOwedEntries({
      brandId: BRAND_ID,
      periodStart: PERIOD_START,
      periodEnd: PERIOD_END,
      campaign,
      creatorIds: [],
    });
    expect(preview.size).toBe(0);
    // No DB read is issued for an explicitly empty creator set.
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});

// ── (f) idempotency — recompute deletes stale creators, never duplicates ──────

describe("(f) idempotency — recompute is upsert-based with stale-row purge", () => {
  it("a creator whose posts all left the window is DELETED from the entry set", async () => {
    const campaign = makeCampaign({ paymentPerVideo: 25, basePayMinViews: 0 });
    mockPrisma.platformPost.findMany.mockResolvedValue([ppRow("creator-1", 1000)]);
    seedCycle(campaign);
    installCloseCapture();

    await calculatePayCycleEntries("pc-1");

    // deleteMany scopes to the payCycle and excludes exactly the active creators
    // (notIn), so a stale creator's row is purged and never double-paid.
    expect(mockPrisma.payCycleEntry.deleteMany).toHaveBeenCalledTimes(1);
    const del = mockPrisma.payCycleEntry.deleteMany.mock.calls[0][0];
    expect(del.where.payCycleId).toBe("pc-1");
    expect(del.where.creatorId.notIn).toEqual(["creator-1"]);
    // Each creator is UPSERTED (idempotent by payCycleId_creatorId), never created blindly.
    expect(mockPrisma.payCycleEntry.upsert).toHaveBeenCalledTimes(1);
    const up = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    expect(up.where.payCycleId_creatorId).toEqual({
      payCycleId: "pc-1",
      creatorId: "creator-1",
    });
  });

  it("when there are NO eligible posts, every entry is purged (notIn __none__)", async () => {
    const campaign = makeCampaign();
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    seedCycle(campaign);
    installCloseCapture();

    await calculatePayCycleEntries("pc-1");

    const del = mockPrisma.payCycleEntry.deleteMany.mock.calls[0][0];
    expect(del.where.creatorId.notIn).toEqual(["__none__"]);
    expect(mockPrisma.payCycleEntry.upsert).not.toHaveBeenCalled();
  });
});

// ── (g) concurrent-write realism — close pays per its own read ────────────────

describe("(g) concurrent-write — the close pays per the set it read", () => {
  it("a metric update visible only after the close's read does not affect this close", async () => {
    const campaign = makeCampaign({ paymentPerVideo: 25, basePayMinViews: 0 });
    // The close reads the platformPost set ONCE; whatever the DB returns for THAT
    // read is authoritative. Simulate the read returning the pre-update views.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      ppRow("creator-1", 1000),
    ]);
    seedCycle(campaign);
    const captured = installCloseCapture();

    await calculatePayCycleEntries("pc-1");

    // Internally consistent: totalViews, videoCount and pay all reflect the SAME
    // single read (1000 views, 1 video, $25) — no torn read across two queries
    // (the fix collapsed close to ONE platformPost read).
    const e = captured.get("creator-1")!;
    expect(e.totalViews).toBe(1000);
    expect(e.videoCount).toBe(1);
    expect(e.totalPay).toBe(25);
    expect(mockPrisma.platformPost.findMany).toHaveBeenCalledTimes(1);
  });
});

// ── (h) zero-view native post — paid per the base-pay min-views gate ──────────

describe("(h) zero-view native post", () => {
  it("with basePayMinViews=0 a zero-view post still earns base pay (gate: views >= min)", async () => {
    const campaign = makeCampaign({ paymentPerVideo: 25, basePayMinViews: 0 });
    mockPrisma.platformPost.findMany.mockResolvedValue([ppRow("creator-1", 0)]);
    seedCycle(campaign);
    const captured = installCloseCapture();

    await calculatePayCycleEntries("pc-1");

    const e = captured.get("creator-1")!;
    expect(e.videoCount).toBe(1);
    expect(e.totalViews).toBe(0);
    expect(e.basePay).toBe(25); // 0 >= 0 → base pay applies
    expect(e.totalPay).toBe(25);
  });

  it("with basePayMinViews=1 a zero-view post earns $0 base (below the gate)", async () => {
    const campaign = makeCampaign({ paymentPerVideo: 25, basePayMinViews: 1 });
    mockPrisma.platformPost.findMany.mockResolvedValue([ppRow("creator-1", 0)]);
    seedCycle(campaign);
    const captured = installCloseCapture();

    await calculatePayCycleEntries("pc-1");

    const e = captured.get("creator-1")!;
    expect(e.videoCount).toBe(1); // counted as a video (not excluded)
    expect(e.basePay).toBe(0); // 0 < 1 → no base pay
    expect(e.totalPay).toBe(0);
  });
});

// ── (i) empty campaign closes cleanly ─────────────────────────────────────────

describe("(i) empty cycle", () => {
  it("no eligible posts → no entries, totalAmount 0, preview empty too", async () => {
    const campaign = makeCampaign();
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    seedCycle(campaign);
    installCloseCapture();

    const preview = await calculateLivePayCycleOwedEntries({
      brandId: BRAND_ID,
      periodStart: PERIOD_START,
      periodEnd: PERIOD_END,
      campaign,
    });
    await calculatePayCycleEntries("pc-1");

    expect(preview.size).toBe(0);
    expect(mockPrisma.payCycleEntry.upsert).not.toHaveBeenCalled();
    const updateArg = mockPrisma.payCycle.update.mock.calls[0][0];
    expect(money(updateArg.data.totalAmount)).toBe(0);
  });
});

// ── self-payment guard (creatorId === brandId) dropped on BOTH paths ──────────

describe("self-payment guard — brand's own id never becomes a payee", () => {
  it("a post whose account.userId === brandId is dropped from preview AND close", async () => {
    const campaign = makeCampaign({ paymentPerVideo: 25, basePayMinViews: 0 });
    mockPrisma.platformPost.findMany.mockResolvedValue([
      ppRow(BRAND_ID, 5000), // org-root leak
      ppRow("creator-1", 1000),
    ]);
    seedCycle(campaign);
    const captured = installCloseCapture();

    const preview = await calculateLivePayCycleOwedEntries({
      brandId: BRAND_ID,
      periodStart: PERIOD_START,
      periodEnd: PERIOD_END,
      campaign,
    });
    await calculatePayCycleEntries("pc-1");

    expect(preview.has(BRAND_ID)).toBe(false);
    expect(captured.has(BRAND_ID)).toBe(false);
    expect(captured.has("creator-1")).toBe(true);
    // The brand's id is excluded from the active set → purged by deleteMany.
    const del = mockPrisma.payCycleEntry.deleteMany.mock.calls[0][0];
    expect(del.where.creatorId.notIn).toEqual(["creator-1"]);
  });
});
