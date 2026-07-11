/**
 * ensureBrandPayCycles — the synchronous, single-brand "automatic by
 * default" path called from the payments-page GET (owner directive: cycles
 * are automatic unless the brand opts out; manual creation stays).
 *
 * Contract under test:
 *  - a null payCycleFrequency on the brand's OWN program campaign is lazily
 *    defaulted to MONTHLY anchored on the 1st AND persisted,
 *  - an explicit frequency the brand picked is never overridden,
 *  - CUSTOM is the opt-out: no default overwrite, no minting,
 *  - mints an OPEN cycle covering "now" when none does; skips when an
 *    open/future cycle already covers now,
 *  - never mints for a brand-linked campaign the brand does not OWN
 *    (userId !== brandId) or for an archived program,
 *  - P2002 (concurrent mint) is swallowed — the cycle exists, which is the
 *    goal,
 *  - CREATION ONLY: cycles are created OPEN; nothing is closed or paid.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";

interface CampaignFixture {
  id: string;
  userId: string;
  brandId: string | null;
  archivedAt: Date | null;
  payCycleFrequency: string | null;
  payCycleAnchorDay: number | null;
  payCycleAnchorWeekday: number | null;
}

const state = vi.hoisted(() => ({
  campaign: null as CampaignFixture | null,
  lastCycle: null as { periodEnd: Date } | null,
  created: [] as Array<{
    campaignId: string;
    brandId: string;
    frequency: string;
    periodStart: Date;
    periodEnd: Date;
    status: string;
  }>,
  updates: [] as Array<Record<string, unknown>>,
  failNextCreateWithP2002: false,
}));

const mockPrisma = vi.hoisted(() => {
  const mp = {
    campaign: {
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        state.updates.push(data);
        return {};
      }),
    },
    payCycle: {
      findFirst: vi.fn(async () => state.lastCycle),
      create: vi.fn(
        async ({ data }: { data: (typeof state.created)[number] }) => {
          if (state.failNextCreateWithP2002) {
            state.failNextCreateWithP2002 = false;
            throw new Prisma.PrismaClientKnownRequestError("unique", {
              code: "P2002",
              clientVersion: "test",
            });
          }
          state.created.push(data);
          return data;
        },
      ),
    },
    // ensureBrandPayCycles now reads the latest end + mints under
    // prisma.$transaction holding the campaign boundary lock; pass the same mock
    // as the tx client so the findFirst/create spies observe the in-tx calls.
    // The lock ($executeRaw) is absent, so the best-effort helper skips it.
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(mp)),
  };
  return mp;
});

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/brand-campaign", () => ({
  getOrCreateBrandCampaign: vi.fn(async () => state.campaign),
}));

import { ensureBrandPayCycles } from "@/lib/pay-cycle-service";

const BRAND = "brand-1";

function programCampaign(
  over: Partial<CampaignFixture> = {},
): CampaignFixture {
  return {
    id: "camp-1",
    userId: BRAND,
    brandId: BRAND,
    archivedAt: null,
    payCycleFrequency: null,
    payCycleAnchorDay: null,
    payCycleAnchorWeekday: null,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.campaign = programCampaign();
  state.lastCycle = null;
  state.created = [];
  state.updates = [];
  state.failNextCreateWithP2002 = false;
});

describe("ensureBrandPayCycles · lazy default", () => {
  it("defaults a null frequency to MONTHLY anchored on the 1st, persists it, and mints", async () => {
    await ensureBrandPayCycles(BRAND);

    expect(state.updates).toEqual([
      { payCycleFrequency: "MONTHLY", payCycleAnchorDay: 1 },
    ]);
    expect(state.created).toHaveLength(1);
    const cycle = state.created[0];
    expect(cycle).toMatchObject({
      campaignId: "camp-1",
      brandId: BRAND,
      frequency: "MONTHLY",
      status: "OPEN",
    });
    // The minted window covers now.
    const now = Date.now();
    expect(cycle.periodStart.getTime()).toBeLessThanOrEqual(now);
    expect(cycle.periodEnd.getTime()).toBeGreaterThan(now);
  });

  it("never overrides an explicit frequency the brand picked", async () => {
    state.campaign = programCampaign({
      payCycleFrequency: "WEEKLY",
      payCycleAnchorWeekday: 1,
    });
    await ensureBrandPayCycles(BRAND);
    expect(state.updates).toHaveLength(0);
    expect(state.created).toHaveLength(1);
    expect(state.created[0].frequency).toBe("WEEKLY");
  });

  it("CUSTOM is the opt-out: no overwrite, no mint", async () => {
    state.campaign = programCampaign({ payCycleFrequency: "CUSTOM" });
    await ensureBrandPayCycles(BRAND);
    expect(state.updates).toHaveLength(0);
    expect(state.created).toHaveLength(0);
  });
});

describe("ensureBrandPayCycles · minting guards", () => {
  it("skips when an open/future cycle already covers now", async () => {
    state.campaign = programCampaign({ payCycleFrequency: "MONTHLY" });
    state.lastCycle = {
      periodEnd: new Date(Date.now() + 7 * 24 * 3600 * 1000),
    };
    await ensureBrandPayCycles(BRAND);
    expect(state.created).toHaveLength(0);
  });

  it("mints the next window when the last cycle has ended", async () => {
    state.campaign = programCampaign({
      payCycleFrequency: "MONTHLY",
      payCycleAnchorDay: 1,
    });
    state.lastCycle = {
      periodEnd: new Date(Date.now() - 24 * 3600 * 1000),
    };
    await ensureBrandPayCycles(BRAND);
    expect(state.created).toHaveLength(1);
    expect(state.created[0].periodEnd.getTime()).toBeGreaterThan(Date.now());
  });

  it("never mints for a brand-linked campaign the brand does not own", async () => {
    state.campaign = programCampaign({ userId: "creator-9" });
    await ensureBrandPayCycles(BRAND);
    expect(state.updates).toHaveLength(0);
    expect(state.created).toHaveLength(0);
  });

  it("never mints for an archived program", async () => {
    state.campaign = programCampaign({ archivedAt: new Date() });
    await ensureBrandPayCycles(BRAND);
    expect(state.created).toHaveLength(0);
  });

  it("swallows P2002 (a concurrent request already minted the window)", async () => {
    state.failNextCreateWithP2002 = true;
    await expect(ensureBrandPayCycles(BRAND)).resolves.toBeUndefined();
    expect(state.created).toHaveLength(0);
  });
});
