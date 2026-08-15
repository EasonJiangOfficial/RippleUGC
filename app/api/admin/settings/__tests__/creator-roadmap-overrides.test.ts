/**
 * PATCH/GET /api/admin/settings — the CREATOR roadmap override column.
 *
 * The creator roadmap authoring tab has no API of its own on purpose: its
 * overrides are one `Json` column on the `SiteSettings` singleton, so it reuses
 * this already-guarded route rather than adding a second admin auth surface to
 * get wrong. These tests pin the two things that buys us:
 *
 *   · a non-admin can neither read nor write it, and no write reaches the DB;
 *   · the SERVER, not the browser, is what sanitises the blob.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const adminAuthMock = vi.hoisted(() => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => adminAuthMock.requireAdmin(...a),
}));

const siteSettingsMock = vi.hoisted(() => ({
  getSiteSettings: vi.fn(),
  invalidateSettingsCache: vi.fn(),
}));
vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: (...a: unknown[]) => siteSettingsMock.getSiteSettings(...a),
  invalidateSettingsCache: (...a: unknown[]) =>
    siteSettingsMock.invalidateSettingsCache(...a),
}));

vi.mock("@/lib/money", () => ({ toNum: (v: unknown) => Number(v) }));

const upsert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: { siteSettings: { upsert } } }));

import { PATCH, GET } from "../route";

const asAdmin = () =>
  adminAuthMock.requireAdmin.mockResolvedValue({ userId: "admin-1", error: null });
const asNonAdmin = () =>
  adminAuthMock.requireAdmin.mockResolvedValue({
    userId: null,
    error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  });

function patchReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin/settings", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function getReq(): NextRequest {
  return new NextRequest("http://localhost/api/admin/settings");
}

beforeEach(() => {
  adminAuthMock.requireAdmin.mockReset();
  siteSettingsMock.getSiteSettings.mockReset();
  siteSettingsMock.invalidateSettingsCache.mockReset();
  upsert.mockReset();
  upsert.mockImplementation(async (args: { update: Record<string, unknown> }) => ({
    id: "default",
    brandSeatPriceUsd: 49,
    creatorRoadmapOverrides: {},
    ...args.update,
  }));
});

describe("a non-admin is refused", () => {
  it("cannot write the creator roadmap overrides, and nothing reaches the DB", async () => {
    asNonAdmin();
    const res = await PATCH(
      patchReq({ creatorRoadmapOverrides: { steps: { campaign: { title: "Hijacked" } } } }),
    );
    expect(res.status).toBe(403);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("cannot read them either", async () => {
    asNonAdmin();
    const res = await GET(getReq());
    expect(res.status).toBe(403);
    expect(siteSettingsMock.getSiteSettings).not.toHaveBeenCalled();
  });
});

describe("an admin edits the roadmap", () => {
  it("persists a sparse blob and invalidates the settings cache", async () => {
    asAdmin();
    const res = await PATCH(
      patchReq({
        creatorRoadmapOverrides: {
          order: ["publish", "campaign"],
          steps: { campaign: { title: "Start your first campaign" } },
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(upsert.mock.calls[0][0].update.creatorRoadmapOverrides).toEqual({
      order: ["publish", "campaign"],
      steps: { campaign: { title: "Start your first campaign" } },
    });
    // Without this the creator-facing read keeps serving the old copy for 30s.
    expect(siteSettingsMock.invalidateSettingsCache).toHaveBeenCalled();
  });

  it("an empty blob is the RESET, and it is stored as empty rather than ignored", async () => {
    asAdmin();
    await PATCH(patchReq({ creatorRoadmapOverrides: {} }));
    expect(upsert.mock.calls[0][0].update.creatorRoadmapOverrides).toEqual({});
  });

  it("a PATCH that does not mention the column leaves it untouched", async () => {
    asAdmin();
    await PATCH(patchReq({ maintenanceMode: true }));
    expect(upsert.mock.calls[0][0].update.creatorRoadmapOverrides).toBeUndefined();
  });
});

describe("the server sanitises the blob, not the browser", () => {
  it("strips a javascript: href, a completed flag and unknown keys", async () => {
    asAdmin();
    await PATCH(
      patchReq({
        creatorRoadmapOverrides: {
          steps: {
            campaign: {
              title: "Renamed",
              href: "javascript:alert(1)",
              completed: true,
              navRules: ["/finances"],
            },
          },
        },
      }),
    );
    expect(upsert.mock.calls[0][0].update.creatorRoadmapOverrides).toEqual({
      steps: { campaign: { title: "Renamed" } },
    });
  });

  it("cannot store `optional: false`, so no PATCH can disarm the Discord fail-open", async () => {
    asAdmin();
    await PATCH(
      patchReq({
        creatorRoadmapOverrides: { steps: { discord: { optional: false, hidden: false } } },
      }),
    );
    expect(upsert.mock.calls[0][0].update.creatorRoadmapOverrides).toEqual({});
  });

  it("a junk value is stored as an empty blob, never raw", async () => {
    asAdmin();
    await PATCH(patchReq({ creatorRoadmapOverrides: "not an object" }));
    expect(upsert.mock.calls[0][0].update.creatorRoadmapOverrides).toEqual({});
  });
});
