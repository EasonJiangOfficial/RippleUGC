/**
 * evaluateAllEditorTrends · alertsEnabled master toggle (org selection).
 *
 * Focused coverage for the Settings → Features "Alerts" master toggle: an
 * org with `alertsEnabled: false` must be excluded from the org-selection
 * query entirely — not merely evaluated-and-suppressed. Uses a FAITHFUL mock
 * of the orgs query (actually filters by the where clause, the way
 * Postgres/Prisma would) so the assertion proves the where clause's real
 * EFFECT, not just its shape.
 *
 * editor-trend-alerts.ts is otherwise untested at the evaluateAllEditorTrends
 * level (no prior test file existed) — this file is scoped to the
 * alertsEnabled gate only, per the org-roadmap-alerts-toggles brief; broader
 * coverage of the editor-trend evaluation logic itself is a pre-existing gap
 * out of scope here.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  user: { findMany: vi.fn() },
  brandTeamMember: { findMany: vi.fn() },
  editorAssignment: { findMany: vi.fn() },
  scheduledPost: { groupBy: vi.fn() },
  editorTrendAlert: { findMany: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockRecordAlert = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: mockRecordAlert,
  }),
);

import { evaluateAllEditorTrends } from "@/worker/editor-trend-alerts";

const NOW = new Date("2026-06-10T05:45:00.000Z");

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
  // No editor team members for any org — evaluateOrg's own early-return path
  // (org-level, unrelated to the toggle); keeps this fixture minimal.
  mockPrisma.brandTeamMember.findMany.mockResolvedValue([]);
});

describe("evaluateAllEditorTrends · alertsEnabled master toggle (org selection)", () => {
  it("EXCLUDES an alertsEnabled:false org entirely — never queries its editor team", async () => {
    stubFaithfulOrgsQuery([
      { id: "org-enabled", alertsEnabled: true },
      { id: "org-disabled", alertsEnabled: false },
    ]);

    const summary = await evaluateAllEditorTrends(NOW);

    expect(summary.orgs).toBe(1);
    expect(mockPrisma.brandTeamMember.findMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.brandTeamMember.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ brandId: "org-enabled" }),
      }),
    );
    // MUTATION-CATCHING: dropping `alertsEnabled: true` from the where
    // clause would make the faithful mock return BOTH orgs, and this call
    // WOULD fire for org-disabled.
    expect(mockPrisma.brandTeamMember.findMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ brandId: "org-disabled" }),
      }),
    );
  });

  it("passes alertsEnabled: true in the orgs query where clause", async () => {
    stubFaithfulOrgsQuery([{ id: "org-enabled", alertsEnabled: true }]);
    await evaluateAllEditorTrends(NOW);

    expect(mockPrisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ role: "BRAND", alertsEnabled: true }),
      }),
    );
  });
});
