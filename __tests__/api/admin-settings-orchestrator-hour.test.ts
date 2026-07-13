/**
 * Phase 1 — refreshOrchestratorHour dual-writes legacy hour columns on PATCH.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireAdmin = vi.hoisted(() => vi.fn());
const mockInvalidate = vi.hoisted(() => vi.fn());
const mockGetSiteSettings = vi.hoisted(() => vi.fn());
const mockUpsert = vi.hoisted(() => vi.fn());

vi.mock("@/lib/admin-auth", () => ({ requireAdmin: mockRequireAdmin }));
vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: mockGetSiteSettings,
  invalidateSettingsCache: mockInvalidate,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { siteSettings: { upsert: mockUpsert } },
}));

import { PATCH } from "@/app/api/admin/settings/route";

const baseRow = {
  id: "default",
  prePostScrollMin: 5,
  postPostScrollMin: 5,
  maxFreeRefreshes: 1,
  maxProRefreshes: 3,
  maxMaxRefreshes: 5,
  viewFreezeDays: 30,
  maintenanceMode: false,
  inspirationAutoRefresh: true,
  inspirationRefreshHour: 3,
  inspirationMaxScrapePerRun: 100,
  autoRefreshEnabled: true,
  autoRefreshHour: 6,
  refreshOrchestratorHour: null,
  costOverrides: {},
  brandSeatPriceUsd: 49,
  brandCalendlyUrl: null,
  opsAlertEmails: null,
  updatedAt: new Date(),
};

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireAdmin.mockResolvedValue({ error: null });
  mockUpsert.mockImplementation(async ({ update, create }) => ({
    ...baseRow,
    ...(update ?? create),
  }));
});

describe("PATCH /api/admin/settings — refreshOrchestratorHour", () => {
  it("dual-writes inspirationRefreshHour and autoRefreshHour when orchestrator hour is set", async () => {
    const req = new NextRequest("http://localhost/api/admin/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshOrchestratorHour: 8 }),
    });

    const res = await PATCH(req, undefined);
    expect(res.status).toBe(200);

    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({
          refreshOrchestratorHour: 8,
          inspirationRefreshHour: 8,
          autoRefreshHour: 8,
        }),
      }),
    );
  });

  it("does not overwrite legacy hours when orchestrator hour is omitted", async () => {
    const req = new NextRequest("http://localhost/api/admin/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ inspirationMaxScrapePerRun: 50 }),
    });

    const res = await PATCH(req, undefined);
    expect(res.status).toBe(200);

    const call = mockUpsert.mock.calls[0][0];
    expect(call.update).toEqual({ inspirationMaxScrapePerRun: 50 });
    expect(call.update).not.toHaveProperty("refreshOrchestratorHour");
    expect(call.update).not.toHaveProperty("inspirationRefreshHour");
    expect(call.update).not.toHaveProperty("autoRefreshHour");
  });
});
