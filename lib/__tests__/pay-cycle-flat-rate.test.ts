/**
 * One-time FLAT RATE — the once-only money property (owner 2026-07-26:
 * "there should be an option for flat rate as well, like just a one-time flat
 * rate payment").
 *
 * Harness mirrors lib/__tests__/pay-cycle-stack2-retainer.test.ts (mocked
 * prisma, exact-dollar mutation pins) because the flat rate is deliberately
 * the retainer's shape with ONE difference — cadence:
 *
 *   retainer  → every cycle, forever.
 *   flat rate → the FIRST cycle that closes for a creator, then never again.
 *
 * That difference lives entirely in CampaignFlatRateClaim, so these tests
 * simulate the real table: an in-memory store whose `create` enforces the same
 * UNIQUE(campaignId, creatorId) Postgres does, and whose `findMany` honours the
 * `payCycleId: { not }` filter the compute core actually issues. A test that
 * merely stubbed `findMany` to a fixed array would prove nothing about the
 * constraint that makes double-payment impossible.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";

/** Mirrors a Postgres unique-violation well enough for the fail-closed path. */
class FakeUniqueViolation extends Error {
  code = "P2002";
  constructor() {
    super("Unique constraint failed on the fields: (`campaignId`,`creatorId`)");
  }
}

interface Claim {
  campaignId: string;
  creatorId: string;
  payCycleId: string;
  amount: Prisma.Decimal;
}

/**
 * Stand-in for the CampaignFlatRateClaim table. `create` enforces the unique
 * index; `findMany` implements exactly the two filter shapes production uses.
 */
const claimStore = vi.hoisted(() => ({ rows: [] as Claim[] }));

const mockPrisma = vi.hoisted(() => ({
  payCycle: { findUnique: vi.fn(), update: vi.fn() },
  payCycleEntry: {
    upsert: vi.fn(),
    deleteMany: vi.fn(),
    aggregate: vi.fn(),
    findMany: vi.fn(),
  },
  scheduledPost: { findMany: vi.fn() },
  // Durable pay claims (owner ruling 2026-08-13): the shared resolver reads
  // this to exclude already-paid identities; the close writes it. Empty =
  // nothing claimed, the pre-claim behaviour these tests assert.
  payCycleVideoClaim: {
    findMany: vi.fn(async () => []),
    createMany: vi.fn(async () => ({ count: 0 })),
  },
  platformPost: { findMany: vi.fn() },
  brandMembership: { findMany: vi.fn() },
  campaignFlatRateClaim: {
    findMany: vi.fn(),
    create: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import {
  calculatePayCycleEntries,
  calculateLivePayCycleOwedEntries,
  claimCampaignFlatRates,
  FlatRateAlreadyClaimedError,
} from "@/lib/pay-cycle-service";

function money(value: unknown): number {
  if (value instanceof Prisma.Decimal) return value.toNumber();
  if (typeof value === "number") return value;
  throw new Error(`Expected a Decimal or number, got ${typeof value}`);
}

function makeCampaign(overrides: Record<string, unknown> = {}) {
  return {
    id: "camp-1",
    paymentPerVideo: 25,
    basePayMinViews: 0,
    viewBonuses: null,
    viewBonusMode: null,
    ...overrides,
  };
}

function makePayCycle(
  campaign: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
) {
  return {
    id: "pc-1",
    campaignId: "camp-1",
    brandId: "brand-1",
    periodStart: new Date("2026-01-01"),
    periodEnd: new Date("2026-01-07"),
    campaign,
    ...overrides,
  };
}

let _postIdSeq = 0;
/**
 * ONE video for `userId`, present on `viewCounts.length` platforms.
 *
 * POST-SEAM SHAPE (PR #879): the compute core reads PlatformPost rows via the
 * shared `selectPayCycleVideoGroupRows`, not `ScheduledPost.targets`. A
 * multi-platform video is N PlatformPost rows sharing ONE parent ScheduledPost
 * id — the `s:` canonical identity that collapses them into a single paid
 * video. Only the fixture SHAPE moved; every dollar assertion is unchanged.
 */
function makePost(userId: string, viewCounts: (number | null)[]) {
  _postIdSeq += 1;
  const scheduledPostId = `sp-${_postIdSeq}`;
  return viewCounts.map((v, i) => ({
    id: `pp-${_postIdSeq}-${i}`,
    platform: "instagram",
    viewCount: v ?? 0,
    mediaUrl: null,
    // Inside the cycle window [2026-01-01, 2026-01-07).
    postedAt: new Date("2026-01-03"),
    excludeFromEarnings: false,
    markedIrrelevantAt: null,
    paymentPerVideoSnapshot: null,
    basePayMinViewsSnapshot: null,
    viewBonusesSnapshot: null,
    viewBonusModeSnapshot: null,
    cpmRateSnapshot: null,
    cpmViewUnitSnapshot: null,
    cpmCapViewsSnapshot: null,
    cpmTiersSnapshot: null,
    cpmModeSnapshot: null,
    cpmMinViewsSnapshot: null,
    tierEvaluationModeSnapshot: null,
    manualEarningsOverride: null,
    overrideSource: null,
    unifiedVideoLink: null,
    scheduledPostTarget: { scheduledPostId },
    connectedAccount: { userId, campaign: null },
  }));
}

function upsertedEntries(): Map<string, Record<string, unknown>> {
  const map = new Map<string, Record<string, unknown>>();
  for (const call of mockPrisma.payCycleEntry.upsert.mock.calls) {
    const create = (call[0] as { create: Record<string, unknown> }).create;
    map.set(create.creatorId as string, create);
  }
  return map;
}

beforeEach(() => {
  vi.clearAllMocks();
  claimStore.rows = [];

  mockPrisma.payCycleEntry.upsert.mockResolvedValue({});
  mockPrisma.payCycleEntry.deleteMany.mockResolvedValue({ count: 0 });
  mockPrisma.payCycleEntry.aggregate.mockResolvedValue({
    _sum: { totalPay: new Prisma.Decimal(0) },
  });
  mockPrisma.payCycleEntry.findMany.mockResolvedValue([]);
  mockPrisma.payCycle.update.mockResolvedValue({});
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.brandMembership.findMany.mockResolvedValue([]);

  mockPrisma.campaignFlatRateClaim.findMany.mockImplementation(
    async (args: {
      where: {
        campaignId: string;
        payCycleId?: { not: string };
        creatorId?: { in: string[] };
      };
    }) => {
      const w = args.where;
      return claimStore.rows.filter(
        (r) =>
          r.campaignId === w.campaignId &&
          (w.payCycleId === undefined || r.payCycleId !== w.payCycleId.not) &&
          (w.creatorId === undefined || w.creatorId.in.includes(r.creatorId)),
      );
    },
  );

  mockPrisma.campaignFlatRateClaim.create.mockImplementation(
    async (args: { data: Claim }) => {
      const d = args.data;
      // The real UNIQUE(campaignId, creatorId) index.
      if (
        claimStore.rows.some(
          (r) => r.campaignId === d.campaignId && r.creatorId === d.creatorId,
        )
      ) {
        throw new FakeUniqueViolation();
      }
      claimStore.rows.push(d);
      return d;
    },
  );
});

describe("one-time flat rate at pay-cycle aggregation", () => {
  it("pays a ZERO-post roster member the full flat rate, and adds it on top of a posting member's video pay", async () => {
    const campaign = makeCampaign({ flatRateEnabled: true, flatRateAmount: 200 });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.platformPost.findMany.mockResolvedValue(makePost("c1", [500]));
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { creatorId: "c1" },
      { creatorId: "c2" },
    ]);

    await calculatePayCycleEntries("pc-1");

    const entries = upsertedEntries();
    const c1 = entries.get("c1")!;
    expect(money(c1.flatRatePay)).toBe(200);
    expect(money(c1.basePay)).toBe(25);
    // Additive composition: video pay + flat rate.
    expect(money(c1.totalPay)).toBe(225);
    expect(c1.videoCount).toBe(1);

    const c2 = entries.get("c2")!;
    expect(c2.videoCount).toBe(0);
    expect(money(c2.basePay)).toBe(0);
    expect(money(c2.flatRatePay)).toBe(200);
    expect(money(c2.totalPay)).toBe(200);
  });

  it("composes ADDITIVELY with the retainer — the two lanes are independent", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle(
        makeCampaign({
          retainerEnabled: true,
          retainerAmount: 100,
          flatRateEnabled: true,
          flatRateAmount: 200,
        }),
      ),
    );
    mockPrisma.platformPost.findMany.mockResolvedValue(makePost("c1", [500]));
    mockPrisma.brandMembership.findMany.mockResolvedValue([{ creatorId: "c1" }]);

    await calculatePayCycleEntries("pc-1");

    const c1 = upsertedEntries().get("c1")!;
    expect(money(c1.basePay)).toBe(25);
    expect(money(c1.retainerPay)).toBe(100);
    expect(money(c1.flatRatePay)).toBe(200);
    expect(money(c1.totalPay)).toBe(325);
  });

  it("no-flat-rate campaigns are byte-identical to today and never query claims or the roster", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle(makeCampaign()),
    );
    mockPrisma.platformPost.findMany.mockResolvedValue(makePost("c1", [500]));

    await calculatePayCycleEntries("pc-1");

    const entries = upsertedEntries();
    expect(money(entries.get("c1")!.totalPay)).toBe(25);
    expect(money(entries.get("c1")!.flatRatePay ?? 0)).toBe(0);
    expect(mockPrisma.brandMembership.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.campaignFlatRateClaim.findMany).not.toHaveBeenCalled();
  });

  it("flatRateEnabled with a null/zero amount pays nothing extra (lane inactive)", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle(
        makeCampaign({ flatRateEnabled: true, flatRateAmount: null }),
      ),
    );
    mockPrisma.platformPost.findMany.mockResolvedValue(makePost("c1", [500]));
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { creatorId: "c1" },
      { creatorId: "c2" },
    ]);

    await calculatePayCycleEntries("pc-1");

    const entries = upsertedEntries();
    expect(money(entries.get("c1")!.totalPay)).toBe(25);
    expect(entries.has("c2")).toBe(false);
  });

  it("never mints a flat-rate entry for the brand itself (self-payment guard)", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle(
        makeCampaign({ flatRateEnabled: true, flatRateAmount: 50 }),
      ),
    );
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { creatorId: "brand-1" },
      { creatorId: "c1" },
    ]);

    await calculatePayCycleEntries("pc-1");

    const entries = upsertedEntries();
    expect(entries.has("brand-1")).toBe(false);
    expect(money(entries.get("c1")!.totalPay)).toBe(50);
  });
});

// ─── THE money property ──────────────────────────────────────────────────────

describe("flat rate pays EXACTLY ONCE across multiple cycles", () => {
  const campaign = () =>
    makeCampaign({ flatRateEnabled: true, flatRateAmount: 200 });

  /** Runs one full close-shaped step: recompute entries, then claim. */
  async function closeCycle(payCycleId: string) {
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle(campaign(), { id: payCycleId }),
    );
    await calculatePayCycleEntries(payCycleId);
    const entries = upsertedEntries();
    // Exactly what closePayCycle derives from the entries it just materialised.
    const flatRateRows = Array.from(entries.values())
      .filter((e) => money(e.flatRatePay ?? 0) > 0)
      .map((e) => ({
        creatorId: e.creatorId as string,
        flatRatePay: e.flatRatePay as Prisma.Decimal,
      }));
    await claimCampaignFlatRates(
      mockPrisma as never,
      payCycleId,
      "camp-1",
      flatRateRows,
    );
    return entries;
  }

  it("pays on the first cycle and $0 on every later cycle, for three cycles running", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([{ creatorId: "c1" }]);
    mockPrisma.platformPost.findMany.mockResolvedValue([]);

    const first = await closeCycle("pc-1");
    expect(money(first.get("c1")!.flatRatePay)).toBe(200);
    expect(money(first.get("c1")!.totalPay)).toBe(200);
    expect(claimStore.rows).toHaveLength(1);

    vi.clearAllMocks();
    reinstallMocks();
    mockPrisma.brandMembership.findMany.mockResolvedValue([{ creatorId: "c1" }]);
    mockPrisma.platformPost.findMany.mockResolvedValue(makePost("c1", [500]));

    const second = await closeCycle("pc-2");
    // Video pay still flows; the flat rate does NOT.
    expect(money(second.get("c1")!.basePay)).toBe(25);
    expect(money(second.get("c1")!.flatRatePay ?? 0)).toBe(0);
    expect(money(second.get("c1")!.totalPay)).toBe(25);

    vi.clearAllMocks();
    reinstallMocks();
    mockPrisma.brandMembership.findMany.mockResolvedValue([{ creatorId: "c1" }]);
    mockPrisma.platformPost.findMany.mockResolvedValue([]);

    const third = await closeCycle("pc-3");
    expect(money(third.get("c1")?.flatRatePay ?? 0)).toBe(0);

    // Exactly one claim ever, carrying the amount actually paid.
    expect(claimStore.rows).toHaveLength(1);
    expect(claimStore.rows[0].payCycleId).toBe("pc-1");
    expect(money(claimStore.rows[0].amount)).toBe(200);
  });

  it("a creator who joins AFTER the first cycle still gets their own one-time payment", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([{ creatorId: "c1" }]);
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    await closeCycle("pc-1");

    vi.clearAllMocks();
    reinstallMocks();
    // c2 joined the roster after cycle 1 closed.
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { creatorId: "c1" },
      { creatorId: "c2" },
    ]);
    mockPrisma.platformPost.findMany.mockResolvedValue([]);

    const second = await closeCycle("pc-2");
    expect(money(second.get("c1")?.flatRatePay ?? 0)).toBe(0);
    expect(money(second.get("c2")!.flatRatePay)).toBe(200);
    expect(claimStore.rows).toHaveLength(2);
  });

  it("RE-computing the SAME cycle still pays it — recompute is idempotent, not self-erasing", async () => {
    // This is what a HELD-cycle re-close, a capture-anchored snapshot, and the
    // maturity-window delta recompute all do. If the lane vanished on the
    // second pass, the maturity delta would sit one flat rate BELOW the
    // persisted total and silently swallow a real bonus/CPM top-up.
    mockPrisma.brandMembership.findMany.mockResolvedValue([{ creatorId: "c1" }]);
    mockPrisma.platformPost.findMany.mockResolvedValue([]);

    await closeCycle("pc-1");
    expect(claimStore.rows).toHaveLength(1);

    vi.clearAllMocks();
    reinstallMocks();
    mockPrisma.brandMembership.findMany.mockResolvedValue([{ creatorId: "c1" }]);
    mockPrisma.platformPost.findMany.mockResolvedValue([]);

    const again = await closeCycle("pc-1");
    expect(money(again.get("c1")!.flatRatePay)).toBe(200);
    expect(money(again.get("c1")!.totalPay)).toBe(200);
    // Re-claiming the SAME cycle is a no-op, not a duplicate row and not a throw.
    expect(claimStore.rows).toHaveLength(1);
  });

  it("turning the lane OFF and back ON does not re-arm an already-paid creator", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([{ creatorId: "c1" }]);
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    await closeCycle("pc-1");

    vi.clearAllMocks();
    reinstallMocks();
    mockPrisma.brandMembership.findMany.mockResolvedValue([{ creatorId: "c1" }]);
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    // Brand re-armed the lane at a HIGHER amount between cycles.
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle(
        makeCampaign({ flatRateEnabled: true, flatRateAmount: 999 }),
        { id: "pc-2" },
      ),
    );

    await calculatePayCycleEntries("pc-2");
    expect(money(upsertedEntries().get("c1")?.flatRatePay ?? 0)).toBe(0);
    expect(claimStore.rows).toHaveLength(1);
  });
});

describe("claimCampaignFlatRates — fail-closed write side", () => {
  it("refuses (throws) when another cycle already claimed the creator, rather than paying twice", async () => {
    claimStore.rows.push({
      campaignId: "camp-1",
      creatorId: "c1",
      payCycleId: "pc-OTHER",
      amount: new Prisma.Decimal(200),
    });
    // A corrupted state: an entry carries flatRatePay even though the claim
    // belongs elsewhere. The close must abort, not mint a second payment.
    await expect(
      claimCampaignFlatRates(mockPrisma as never, "pc-1", "camp-1", [
        { creatorId: "c1", flatRatePay: new Prisma.Decimal(200) },
      ]),
    ).rejects.toBeInstanceOf(FlatRateAlreadyClaimedError);

    // Nothing new was written.
    expect(claimStore.rows).toHaveLength(1);
    expect(mockPrisma.campaignFlatRateClaim.create).not.toHaveBeenCalled();
  });

  it("writes nothing — and touches the claim table not at all — when no entry carries a flat rate", async () => {
    // A campaign with no flat-rate lane must be byte-identical to the
    // pre-flat-rate close path: not one extra query.
    await claimCampaignFlatRates(mockPrisma as never, "pc-1", "camp-1", []);
    expect(claimStore.rows).toHaveLength(0);
    expect(mockPrisma.campaignFlatRateClaim.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.campaignFlatRateClaim.create).not.toHaveBeenCalled();
  });
});

describe("live owed preview mirrors what the close will pay", () => {
  it("includes the flat rate for a zero-post member on a never-closed cycle", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    mockPrisma.brandMembership.findMany.mockResolvedValue([{ creatorId: "c1" }]);

    const entries = await calculateLivePayCycleOwedEntries({
      brandId: "brand-1",
      periodStart: new Date("2026-01-01"),
      periodEnd: new Date("2026-01-07"),
      campaign: makeCampaign({
        flatRateEnabled: true,
        flatRateAmount: 200,
      }) as never,
      campaignId: "camp-1",
      payCycleId: "pc-1",
    });

    expect(entries.get("c1")!.flatRatePay).toBe(200);
    expect(entries.get("c1")!.totalPay).toBe(200);
  });

  it("EXCLUDES a creator whose flat rate an earlier cycle already spent", async () => {
    claimStore.rows.push({
      campaignId: "camp-1",
      creatorId: "c1",
      payCycleId: "pc-1",
      amount: new Prisma.Decimal(200),
    });
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { creatorId: "c1" },
      { creatorId: "c2" },
    ]);

    const entries = await calculateLivePayCycleOwedEntries({
      brandId: "brand-1",
      periodStart: new Date("2026-01-08"),
      periodEnd: new Date("2026-01-14"),
      campaign: makeCampaign({
        flatRateEnabled: true,
        flatRateAmount: 200,
      }) as never,
      campaignId: "camp-1",
      payCycleId: "pc-2",
    });

    expect(entries.has("c1")).toBe(false);
    expect(entries.get("c2")!.flatRatePay).toBe(200);
  });
});

/** beforeEach's mock wiring, re-applied after an inline vi.clearAllMocks(). */
function reinstallMocks() {
  mockPrisma.payCycleEntry.upsert.mockResolvedValue({});
  mockPrisma.payCycleEntry.deleteMany.mockResolvedValue({ count: 0 });
  mockPrisma.payCycleEntry.aggregate.mockResolvedValue({
    _sum: { totalPay: new Prisma.Decimal(0) },
  });
  mockPrisma.payCycleEntry.findMany.mockResolvedValue([]);
  mockPrisma.payCycle.update.mockResolvedValue({});
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.brandMembership.findMany.mockResolvedValue([]);
  mockPrisma.campaignFlatRateClaim.findMany.mockImplementation(
    async (args: {
      where: {
        campaignId: string;
        payCycleId?: { not: string };
        creatorId?: { in: string[] };
      };
    }) => {
      const w = args.where;
      return claimStore.rows.filter(
        (r) =>
          r.campaignId === w.campaignId &&
          (w.payCycleId === undefined || r.payCycleId !== w.payCycleId.not) &&
          (w.creatorId === undefined || w.creatorId.in.includes(r.creatorId)),
      );
    },
  );
  mockPrisma.campaignFlatRateClaim.create.mockImplementation(
    async (args: { data: Claim }) => {
      const d = args.data;
      if (
        claimStore.rows.some(
          (r) => r.campaignId === d.campaignId && r.creatorId === d.creatorId,
        )
      ) {
        throw new FakeUniqueViolation();
      }
      claimStore.rows.push(d);
      return d;
    },
  );
}
