/**
 * evaluateAllVaTrends · alertsEnabled master toggle (org selection).
 *
 * Same coverage pattern as editor-trend-alerts-alerts-enabled.test.ts and
 * creator-trend-alerts.test.ts's "alertsEnabled master toggle" block: a
 * FAITHFUL mock of the orgs query proves an alertsEnabled:false org is
 * excluded from the org-selection query's real EFFECT (not just its shape),
 * scoped to the toggle only — va-trend-alerts.ts has no prior
 * evaluateAllVaTrends-level test file (only a cron-registration structural
 * test exists), which is a pre-existing coverage gap out of scope here.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  user: { findMany: vi.fn() },
  vaTrendAlert: { findMany: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockRecordAlert = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: mockRecordAlert,
  }),
);

const mockGetOrgVasOverview = vi.hoisted(() => vi.fn().mockResolvedValue([]));
vi.mock("@/lib/va/leader-overview", () => ({
  getOrgVasOverview: mockGetOrgVasOverview,
}));

import { evaluateAllVaTrends } from "@/worker/va-trend-alerts";

const NOW = new Date("2026-06-10T06:00:00.000Z");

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
  mockGetOrgVasOverview.mockResolvedValue([]);
});

describe("evaluateAllVaTrends · alertsEnabled master toggle (org selection)", () => {
  it("EXCLUDES an alertsEnabled:false org entirely — never queries its VA overview", async () => {
    stubFaithfulOrgsQuery([
      { id: "org-enabled", alertsEnabled: true },
      { id: "org-disabled", alertsEnabled: false },
    ]);

    const summary = await evaluateAllVaTrends(NOW);

    expect(summary.orgs).toBe(1);
    expect(mockGetOrgVasOverview).toHaveBeenCalledTimes(1);
    expect(mockGetOrgVasOverview).toHaveBeenCalledWith(
      "org-enabled",
      expect.anything(),
    );
    // MUTATION-CATCHING: dropping `alertsEnabled: true` from the where
    // clause would make the faithful mock return BOTH orgs, and this call
    // WOULD fire for org-disabled too.
    expect(mockGetOrgVasOverview).not.toHaveBeenCalledWith(
      "org-disabled",
      expect.anything(),
    );
  });

  it("passes alertsEnabled: true in the orgs query where clause", async () => {
    stubFaithfulOrgsQuery([{ id: "org-enabled", alertsEnabled: true }]);
    await evaluateAllVaTrends(NOW);

    expect(mockPrisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ role: "BRAND", alertsEnabled: true }),
      }),
    );
  });
});
