/**
 * autoCreatePayCycles — the daily auto-creation sweep behind the
 * `auto-pay-cycles` worker cron.
 *
 * Contract under test:
 *  - creates an OPEN cycle covering "now" for every brand program campaign
 *    with payCycleFrequency set, aligned to the campaign anchor,
 *  - is idempotent per day (a second run after the first creates nothing),
 *  - manual/CUSTOM cycles win: a future-dated cycle pauses auto-creation,
 *    and once it ends the next auto cycle starts at its periodEnd,
 *  - campaigns with payCycleFrequency null are untouched,
 *  - creator-side campaign copies (userId !== brandId) never mint cycles,
 *  - a CUSTOM frequency value never auto-rolls,
 *  - P2002 (concurrent create) is swallowed and the sweep continues,
 *  - CREATION ONLY: cycles are created with status OPEN; the sweep never
 *    closes a cycle and never touches Payment rows.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Prisma } from "@prisma/client";

interface CampaignFixture {
  id: string;
  userId: string;
  brandId: string | null;
  payCycleFrequency: string | null;
  payCycleAnchorDay?: number | null;
  payCycleAnchorWeekday?: number | null;
  payCycles: Array<{ periodEnd: Date }>;
}

const state = vi.hoisted(() => ({
  campaigns: [] as Array<Record<string, unknown>>,
  created: [] as Array<{
    campaignId: string;
    brandId: string;
    frequency: string;
    periodStart: Date;
    periodEnd: Date;
    status: string;
  }>,
  failNextCreateWithP2002: false,
}));

const mockPrisma = vi.hoisted(() => {
  const mp = {
    campaign: {
      findMany: vi.fn(async () => state.campaigns),
    },
    payCycle: {
      // Auto-create now RE-READS the latest periodEnd under the boundary lock
      // (the preloaded campaign.payCycles[0] may be stale w.r.t. a concurrent
      // capture-extend). Mirror the preloaded value for the queried campaign.
      findFirst: vi.fn(async ({ where }: { where: { campaignId: string } }) => {
        const c = state.campaigns.find(
          (x) => (x as { id?: string }).id === where.campaignId,
        ) as { payCycles?: Array<{ periodEnd: Date }> } | undefined;
        const last = c?.payCycles?.[0];
        return last ? { periodEnd: last.periodEnd } : null;
      }),
      create: vi.fn(
        async ({
          data,
        }: {
          data: (typeof state.created)[number];
        }) => {
          if (state.failNextCreateWithP2002) {
            state.failNextCreateWithP2002 = false;
            throw new Prisma.PrismaClientKnownRequestError("unique", {
              code: "P2002",
              clientVersion: "test",
            });
          }
          state.created.push(data);
          return { id: `pc-${state.created.length}`, ...data };
        },
      ),
    },
    // Tripwires: the sweep must NEVER close cycles or touch payments.
    payment: {
      create: vi.fn(async () => {
        throw new Error("autoCreatePayCycles must never create Payment rows");
      }),
    },
    // The real acquirePayCycleBoundaryLock calls tx.$executeRaw — record it so a
    // test can assert the boundary lock is taken with the campaign key.
    $executeRaw: vi.fn(async (_q?: unknown) => 0),
    // Auto-create mints under prisma.$transaction holding the campaign boundary
    // lock; pass the same mock as the tx client so the findFirst/create spies
    // observe the in-tx calls.
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(mp)),
  };
  return mp;
});

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { autoCreatePayCycles } from "@/lib/pay-cycle-service";

const NOW = new Date("2026-06-10T05:15:00.000Z"); // Wednesday

function seed(c: CampaignFixture): void {
  state.campaigns.push(c as unknown as Record<string, unknown>);
}

beforeEach(() => {
  state.campaigns.length = 0;
  state.created.length = 0;
  state.failNextCreateWithP2002 = false;
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("autoCreatePayCycles — boundary lock (concurrency C1)", () => {
  it("takes the campaign boundary lock (keyed on campaignId) before minting", async () => {
    seed({
      id: "camp-lock",
      userId: "brand-1",
      brandId: "brand-1",
      payCycleFrequency: "MONTHLY",
      payCycleAnchorDay: 1,
      payCycleAnchorWeekday: null,
      payCycles: [],
    });

    await autoCreatePayCycles();

    // A cycle was minted, and the advisory lock for THIS campaign was taken.
    expect(state.created).toHaveLength(1);
    expect(mockPrisma.$executeRaw).toHaveBeenCalledTimes(1);
    const lockArg = mockPrisma.$executeRaw.mock.calls[0]?.[0] as unknown as {
      values: unknown[];
    };
    expect(lockArg.values).toContain("pay-cycle-boundary:camp-lock");
  });
});

describe("autoCreatePayCycles — anchored creation", () => {
  it("creates a MONTHLY cycle aligned to the anchor day, covering now, status OPEN", async () => {
    seed({
      id: "camp-1",
      userId: "brand-1",
      brandId: "brand-1",
      payCycleFrequency: "MONTHLY",
      payCycleAnchorDay: 1,
      payCycleAnchorWeekday: null,
      payCycles: [],
    });

    await autoCreatePayCycles();

    expect(state.created).toHaveLength(1);
    const c = state.created[0];
    expect(c.campaignId).toBe("camp-1");
    expect(c.brandId).toBe("brand-1");
    expect(c.frequency).toBe("MONTHLY");
    expect(c.status).toBe("OPEN");
    expect(c.periodStart.toISOString()).toBe("2026-06-01T00:00:00.000Z");
    expect(c.periodEnd.toISOString()).toBe("2026-07-01T00:00:00.000Z");
  });

  it("creates a WEEKLY cycle aligned to the anchor weekday (Monday)", async () => {
    seed({
      id: "camp-w",
      userId: "brand-1",
      brandId: "brand-1",
      payCycleFrequency: "WEEKLY",
      payCycleAnchorDay: null,
      payCycleAnchorWeekday: 1,
      payCycles: [],
    });

    await autoCreatePayCycles();

    expect(state.created).toHaveLength(1);
    expect(state.created[0].periodStart.toISOString()).toBe(
      "2026-06-08T00:00:00.000Z",
    );
    expect(state.created[0].periodEnd.toISOString()).toBe(
      "2026-06-15T00:00:00.000Z",
    );
  });

  it("creates a BIWEEKLY cycle running 14 days from an aligned previous end", async () => {
    seed({
      id: "camp-bw",
      userId: "brand-1",
      brandId: "brand-1",
      payCycleFrequency: "BIWEEKLY",
      payCycleAnchorDay: null,
      payCycleAnchorWeekday: 1,
      payCycles: [{ periodEnd: new Date("2026-06-08T00:00:00.000Z") }],
    });

    await autoCreatePayCycles();

    expect(state.created).toHaveLength(1);
    expect(state.created[0].periodStart.toISOString()).toBe(
      "2026-06-08T00:00:00.000Z",
    );
    expect(state.created[0].periodEnd.toISOString()).toBe(
      "2026-06-22T00:00:00.000Z",
    );
  });

  it("MONTHLY anchor 28 spans February correctly", async () => {
    vi.setSystemTime(new Date("2026-02-10T05:15:00.000Z"));
    seed({
      id: "camp-28",
      userId: "brand-1",
      brandId: "brand-1",
      payCycleFrequency: "MONTHLY",
      payCycleAnchorDay: 28,
      payCycleAnchorWeekday: null,
      payCycles: [{ periodEnd: new Date("2026-01-28T00:00:00.000Z") }],
    });

    await autoCreatePayCycles();

    expect(state.created).toHaveLength(1);
    expect(state.created[0].periodStart.toISOString()).toBe(
      "2026-01-28T00:00:00.000Z",
    );
    expect(state.created[0].periodEnd.toISOString()).toBe(
      "2026-02-28T00:00:00.000Z",
    );
  });
});

describe("autoCreatePayCycles — idempotency and coexistence with manual cycles", () => {
  it("is idempotent: a re-run after the cycle exists creates nothing new", async () => {
    const fixture: CampaignFixture = {
      id: "camp-1",
      userId: "brand-1",
      brandId: "brand-1",
      payCycleFrequency: "MONTHLY",
      payCycleAnchorDay: 1,
      payCycleAnchorWeekday: null,
      payCycles: [],
    };
    seed(fixture);

    await autoCreatePayCycles();
    expect(state.created).toHaveLength(1);

    // Simulate the DB after the first run: the created cycle is now the
    // campaign's latest (periodEnd July 1 > now June 10).
    fixture.payCycles = [{ periodEnd: state.created[0].periodEnd }];
    await autoCreatePayCycles();

    expect(state.created).toHaveLength(1); // nothing new
  });

  it("a future-dated manual/CUSTOM cycle pauses auto-creation entirely", async () => {
    seed({
      id: "camp-1",
      userId: "brand-1",
      brandId: "brand-1",
      payCycleFrequency: "MONTHLY",
      payCycleAnchorDay: 1,
      payCycleAnchorWeekday: null,
      // A custom one-off cycle the brand created for June 20 - July 5.
      payCycles: [{ periodEnd: new Date("2026-07-05T00:00:00.000Z") }],
    });

    await autoCreatePayCycles();

    expect(state.created).toHaveLength(0);
  });

  it("after a manual cycle ends, the next auto cycle starts at its periodEnd (manual wins, no overlap)", async () => {
    vi.setSystemTime(new Date("2026-07-06T05:15:00.000Z"));
    seed({
      id: "camp-1",
      userId: "brand-1",
      brandId: "brand-1",
      payCycleFrequency: "MONTHLY",
      payCycleAnchorDay: 1,
      payCycleAnchorWeekday: null,
      payCycles: [{ periodEnd: new Date("2026-07-05T00:00:00.000Z") }],
    });

    await autoCreatePayCycles();

    expect(state.created).toHaveLength(1);
    // Stub from the manual cycle's end to the next anchor boundary.
    expect(state.created[0].periodStart.toISOString()).toBe(
      "2026-07-05T00:00:00.000Z",
    );
    expect(state.created[0].periodEnd.toISOString()).toBe(
      "2026-08-01T00:00:00.000Z",
    );
  });
});

describe("autoCreatePayCycles — exclusions", () => {
  it("leaves campaigns with payCycleFrequency null completely alone", async () => {
    seed({
      id: "camp-off",
      userId: "brand-1",
      brandId: "brand-1",
      payCycleFrequency: null,
      payCycles: [],
    });

    await autoCreatePayCycles();

    expect(state.created).toHaveLength(0);
  });

  it("skips creator-side campaign copies (userId !== brandId) so cycles exist once per brand", async () => {
    seed({
      id: "camp-creator-copy",
      userId: "creator-9",
      brandId: "brand-1",
      payCycleFrequency: "MONTHLY",
      payCycleAnchorDay: 1,
      payCycleAnchorWeekday: null,
      payCycles: [],
    });
    seed({
      id: "camp-brand-own",
      userId: "brand-1",
      brandId: "brand-1",
      payCycleFrequency: "MONTHLY",
      payCycleAnchorDay: 1,
      payCycleAnchorWeekday: null,
      payCycles: [],
    });

    await autoCreatePayCycles();

    expect(state.created).toHaveLength(1);
    expect(state.created[0].campaignId).toBe("camp-brand-own");
  });

  it("never auto-rolls a CUSTOM (or unknown) frequency value", async () => {
    seed({
      id: "camp-custom",
      userId: "brand-1",
      brandId: "brand-1",
      payCycleFrequency: "CUSTOM",
      payCycles: [],
    });

    await autoCreatePayCycles();

    expect(state.created).toHaveLength(0);
  });

  it("skips campaigns without a brandId", async () => {
    seed({
      id: "camp-solo",
      userId: "creator-1",
      brandId: null,
      payCycleFrequency: "WEEKLY",
      payCycles: [],
    });

    await autoCreatePayCycles();

    expect(state.created).toHaveLength(0);
  });
});

describe("autoCreatePayCycles — race safety and money safety", () => {
  it("swallows P2002 (concurrent create) and continues with the next campaign", async () => {
    seed({
      id: "camp-a",
      userId: "brand-1",
      brandId: "brand-1",
      payCycleFrequency: "MONTHLY",
      payCycleAnchorDay: 1,
      payCycleAnchorWeekday: null,
      payCycles: [],
    });
    seed({
      id: "camp-b",
      userId: "brand-2",
      brandId: "brand-2",
      payCycleFrequency: "MONTHLY",
      payCycleAnchorDay: 1,
      payCycleAnchorWeekday: null,
      payCycles: [],
    });
    state.failNextCreateWithP2002 = true;

    await autoCreatePayCycles();

    expect(state.created).toHaveLength(1);
    expect(state.created[0].campaignId).toBe("camp-b");
  });

  it("never touches Payment rows (creation only, no auto-pay)", async () => {
    seed({
      id: "camp-1",
      userId: "brand-1",
      brandId: "brand-1",
      payCycleFrequency: "MONTHLY",
      payCycleAnchorDay: 1,
      payCycleAnchorWeekday: null,
      payCycles: [],
    });

    await autoCreatePayCycles();

    expect(mockPrisma.payment.create).not.toHaveBeenCalled();
  });
});

describe("autoCreatePayCycles — archived-campaign exclusion (Codex review)", () => {
  it("the campaign query pins archivedAt: null so soft-archived campaigns never mint cycles", async () => {
    state.campaigns = [];
    await autoCreatePayCycles();
    expect(mockPrisma.campaign.findMany).toHaveBeenCalledTimes(1);
    const calls = mockPrisma.campaign.findMany.mock.calls as unknown as Array<
      [{ where: { archivedAt: unknown; payCycleFrequency: unknown } }]
    >;
    expect(calls[0][0].where.archivedAt).toBeNull();
    expect(calls[0][0].where.payCycleFrequency).toEqual({ not: null });
  });
});

