/**
 * evaluateAllCampaignTrends · alertsEnabled master toggle (org selection).
 *
 * Same coverage pattern as the sibling *-alerts-enabled.test.ts files: a
 * FAITHFUL mock of the orgs query proves an alertsEnabled:false org is
 * excluded from the org-selection query's real EFFECT, scoped to the toggle
 * only. campaign-pace-alerts.ts has no prior evaluateAllCampaignTrends-level
 * test file — a pre-existing coverage gap out of scope here.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  user: { findMany: vi.fn() },
  campaign: { findMany: vi.fn() },
  campaignTrendAlert: { findMany: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockRecordAlert = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: mockRecordAlert,
  }),
);

import { evaluateAllCampaignTrends } from "@/worker/campaign-pace-alerts";

const NOW = new Date("2026-06-10T06:31:00.000Z");

function stubFaithfulOrgsQuery(
  orgs: Array<{ id: string; alertsEnabled: boolean }>,
) {
  mockPrisma.user.findMany.mockImplementation((args: unknown) => {
    const where = (args as { where?: Record<string, unknown> } | undefined)
      ?.where;
    if (where && "role" in where) {
      return Promise.resolve(
        orgs.filter((o) => where.alertsEnabled !== true || o.alertsEnabled === true),
      );
    }
    return Promise.resolve([]);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.user.findMany.mockReset();
  mockPrisma.campaign.findMany.mockResolvedValue([]);
});

describe("evaluateAllCampaignTrends · alertsEnabled master toggle (org selection)", () => {
  it("EXCLUDES an alertsEnabled:false org entirely — never queries its campaigns", async () => {
    stubFaithfulOrgsQuery([
      { id: "org-enabled", alertsEnabled: true },
      { id: "org-disabled", alertsEnabled: false },
    ]);

    const summary = await evaluateAllCampaignTrends(NOW);

    expect(summary.orgs).toBe(1);
    expect(mockPrisma.campaign.findMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.campaign.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ brandId: "org-enabled" }),
      }),
    );
    // MUTATION-CATCHING: dropping `alertsEnabled: true` from the where
    // clause would make the faithful mock return BOTH orgs, and this call
    // WOULD fire for org-disabled too.
    expect(mockPrisma.campaign.findMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ brandId: "org-disabled" }),
      }),
    );
  });

  it("passes alertsEnabled: true in the orgs query where clause", async () => {
    stubFaithfulOrgsQuery([{ id: "org-enabled", alertsEnabled: true }]);
    await evaluateAllCampaignTrends(NOW);

    expect(mockPrisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ role: "BRAND", alertsEnabled: true }),
      }),
    );
  });
});
