/**
 * Edge case — autoCreatePayCycles MONTHLY period boundary.
 *
 * FIXED: the MONTHLY branch in lib/pay-cycle-service.ts previously built
 * periodEnd with the LOCAL-time `new Date(y, m, d)` constructor + LOCAL
 * getters, which produced two defects:
 *   1. TZ shift — the boundary was offset by the server's UTC offset, away
 *      from the UTC `publishedAt` comparison in calculatePayCycleEntries.
 *   2. Day overflow — Jan 31 + 1 month rolled forward to Mar 3, skipping
 *      February entirely (a ~5-week "monthly" cycle, no Feb boundary).
 *
 * The fix uses Date.UTC with end-of-month clamping (mirroring the addWeeks
 * already used by WEEKLY/BIWEEKLY). This test runs under a deliberately
 * non-UTC TZ so the old local-time logic would fail, and asserts the exact
 * UTC periodEnd handed to createPayCycle.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Run the whole file in a non-UTC zone: under the old local-time constructor
// this offset would shift the boundary away from UTC and the assertions below
// would fail. Set before importing the module under test.
process.env.TZ = "America/New_York";

type Campaign = {
  id: string;
  // Auto-creation only runs for the brand's OWN program campaign
  // (userId === brandId) — creator-side copies are skipped.
  userId: string;
  brandId: string | null;
  payCycleFrequency: "WEEKLY" | "BIWEEKLY" | "MONTHLY" | null;
  payCycles: Array<{ periodEnd: Date }>;
};

const state = vi.hoisted(() => ({
  campaigns: [] as Array<Record<string, unknown>>,
  created: [] as Array<{ periodStart: Date; periodEnd: Date; frequency: string }>,
}));

const mockPrisma = vi.hoisted(() => {
  const mp = {
    campaign: {
      findMany: vi.fn(async () => state.campaigns),
    },
    payCycle: {
      // In-tx re-read of the latest periodEnd under the boundary lock — mirror
      // the preloaded campaign.payCycles[0] for the queried campaign.
      findFirst: vi.fn(async ({ where }: { where: { campaignId: string } }) => {
        const c = state.campaigns.find(
          (x) => (x as { id?: string }).id === where.campaignId,
        ) as { payCycles?: Array<{ periodEnd: Date }> } | undefined;
        const last = c?.payCycles?.[0];
        return last ? { periodEnd: last.periodEnd } : null;
      }),
      create: vi.fn(
        async ({ data }: { data: { periodStart: Date; periodEnd: Date; frequency: string } }) => {
          state.created.push({
            periodStart: data.periodStart,
            periodEnd: data.periodEnd,
            frequency: data.frequency,
          });
          return { id: `pc-${state.created.length}`, ...data };
        },
      ),
    },
    // Auto-create mints under prisma.$transaction holding the boundary lock;
    // pass the same mock as the tx client. The lock ($executeRaw) is absent, so
    // the best-effort helper skips it at the unit level.
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(mp)),
  };
  return mp;
});

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { autoCreatePayCycles } from "@/lib/pay-cycle-service";

function seedCampaign(c: Campaign): void {
  state.campaigns.push(c);
}

beforeEach(() => {
  state.campaigns.length = 0;
  state.created.length = 0;
  vi.clearAllMocks();
  // Pin "now" well after every seeded periodEnd so the `lastEnd > now` skip
  // guard never fires — keeps the suite deterministic regardless of the
  // machine's wall clock.
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-06-01T00:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("autoCreatePayCycles MONTHLY boundary (UTC, no overflow)", () => {
  it("Jan 31 + 1 month clamps to Feb 28 in UTC — does NOT overflow to March", async () => {
    seedCampaign({
      id: "camp-1",
      userId: "brand-1",
      brandId: "brand-1",
      payCycleFrequency: "MONTHLY",
      payCycles: [{ periodEnd: new Date("2026-01-31T12:00:00.000Z") }],
    });

    await autoCreatePayCycles();

    expect(state.created).toHaveLength(1);
    // Old local-time logic under America/New_York produced 2026-03-03T05:00Z
    // (skipped February, TZ-shifted). The fix clamps to the last day of the
    // target month and stays UTC, preserving the time-of-day.
    expect(state.created[0].periodEnd.toISOString()).toBe("2026-02-28T12:00:00.000Z");
  });

  it("Jan 31 in a leap year clamps to Feb 29", async () => {
    seedCampaign({
      id: "camp-leap",
      userId: "brand-1",
      brandId: "brand-1",
      payCycleFrequency: "MONTHLY",
      payCycles: [{ periodEnd: new Date("2024-01-31T00:00:00.000Z") }],
    });

    await autoCreatePayCycles();

    expect(state.created[0].periodEnd.toISOString()).toBe("2024-02-29T00:00:00.000Z");
  });

  it("mid-month MONTHLY boundary is exactly +1 month in UTC (no TZ shift)", async () => {
    seedCampaign({
      id: "camp-mid",
      userId: "brand-1",
      brandId: "brand-1",
      payCycleFrequency: "MONTHLY",
      payCycles: [{ periodEnd: new Date("2026-03-15T00:00:00.000Z") }],
    });

    await autoCreatePayCycles();

    // Old logic under NY shifted this to 2026-04-14T04:00Z.
    expect(state.created[0].periodEnd.toISOString()).toBe("2026-04-15T00:00:00.000Z");
  });

  it("December rolls the year over (Dec -> Jan next year), preserving time-of-day", async () => {
    // Use a past December (the `lastEnd > now` guard skips future cycles).
    seedCampaign({
      id: "camp-dec",
      userId: "brand-1",
      brandId: "brand-1",
      payCycleFrequency: "MONTHLY",
      payCycles: [{ periodEnd: new Date("2025-12-05T08:30:00.000Z") }],
    });

    await autoCreatePayCycles();

    expect(state.created[0].periodEnd.toISOString()).toBe("2026-01-05T08:30:00.000Z");
  });

  it("midnight-UTC boundary stays at midnight UTC (boundary-millisecond contract)", async () => {
    seedCampaign({
      id: "camp-midnight",
      userId: "brand-1",
      brandId: "brand-1",
      payCycleFrequency: "MONTHLY",
      payCycles: [{ periodEnd: new Date("2026-01-01T00:00:00.000Z") }],
    });

    await autoCreatePayCycles();

    expect(state.created[0].periodEnd.toISOString()).toBe("2026-02-01T00:00:00.000Z");
  });

  it("WEEKLY/BIWEEKLY remain UTC-safe via addWeeks (regression guard)", async () => {
    seedCampaign({
      id: "camp-w",
      userId: "brand-1",
      brandId: "brand-1",
      payCycleFrequency: "WEEKLY",
      payCycles: [{ periodEnd: new Date("2026-01-31T12:00:00.000Z") }],
    });
    seedCampaign({
      id: "camp-bw",
      userId: "brand-1",
      brandId: "brand-1",
      payCycleFrequency: "BIWEEKLY",
      payCycles: [{ periodEnd: new Date("2026-01-31T12:00:00.000Z") }],
    });

    await autoCreatePayCycles();

    const weekly = state.created.find((c) => c.frequency === "WEEKLY");
    const biweekly = state.created.find((c) => c.frequency === "BIWEEKLY");
    expect(weekly?.periodEnd.toISOString()).toBe("2026-02-07T12:00:00.000Z");
    expect(biweekly?.periodEnd.toISOString()).toBe("2026-02-14T12:00:00.000Z");
  });
});
