import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { AdminGrant } from "@/lib/admin/surfaces";

const mocks = vi.hoisted(() => ({
  requireAdminAny: vi.fn(), callerAdminGrants: vi.fn(), getSiteSettings: vi.fn(),
  invalidateSettingsCache: vi.fn(), upsert: vi.fn(),
}));
vi.mock("@/lib/admin-auth", () => ({ requireAdminAny: mocks.requireAdminAny, callerAdminGrants: mocks.callerAdminGrants }));
vi.mock("@/lib/site-settings", () => ({ getSiteSettings: mocks.getSiteSettings, invalidateSettingsCache: mocks.invalidateSettingsCache }));
vi.mock("@/lib/prisma", () => ({ prisma: { siteSettings: { upsert: mocks.upsert } } }));
import { GET, PATCH } from "@/app/api/admin/settings/route";
import { SETTINGS_FIELD_GRANT } from "@/lib/admin/settings-permissions";

function request(body?: unknown) {
  return new NextRequest("http://localhost/api/admin/settings", body === undefined ? {} : {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireAdminAny.mockResolvedValue({ userId: "admin", error: null });
  mocks.callerAdminGrants.mockResolvedValue(null);
  mocks.getSiteSettings.mockResolvedValue({ id: "default", mcpConnectorMode: "OFF", brandSeatPriceUsd: 49 });
  mocks.upsert.mockImplementation(async ({ update }) => ({ id: "default", brandSeatPriceUsd: 49, ...update }));
});

describe("admin MCP connector mode", () => {
  it("GET returns the saved mode", async () => {
    const res = await GET(request());
    expect(res.status).toBe(200);
    expect((await res.json()).mcpConnectorMode).toBe("OFF");
  });
  it.each(["OFF", "ADMIN", "ALL"])("accepts %s and invalidates the existing settings cache", async mode => {
    const res = await PATCH(request({ mcpConnectorMode: mode }));
    expect(res.status).toBe(200);
    expect((await res.json()).mcpConnectorMode).toBe(mode);
    expect(mocks.upsert).toHaveBeenCalledWith({ where: { id: "default" }, update: { mcpConnectorMode: mode }, create: { id: "default", mcpConnectorMode: mode } });
    expect(mocks.invalidateSettingsCache).toHaveBeenCalledTimes(1);
  });
  it.each(["on", "all", "", null, true, 1, {}, []])("rejects invalid mode %j with 400", async mode => {
    const res = await PATCH(request({ mcpConnectorMode: mode }));
    expect(res.status).toBe(400);
    expect((await res.json()).error.mcpConnectorMode).toBeDefined();
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.invalidateSettingsCache).not.toHaveBeenCalled();
  });
  it("omission leaves the mode untouched", async () => {
    expect((await PATCH(request({ maxProRefreshes: 4 }))).status).toBe(200);
    expect(mocks.upsert.mock.calls[0][0].update).toEqual({ maxProRefreshes: 4 });
  });
  it.each([[], ["page:settings"], ["page:settings", "settings.ops"], ["page:creator-roadmap"]])("SR-44 denies a scoped admin without security: %j", async (...grants) => {
    mocks.callerAdminGrants.mockResolvedValue(grants);
    const res = await PATCH(request({ mcpConnectorMode: "ALL", maxProRefreshes: 4 }));
    expect(res.status).toBe(403);
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.invalidateSettingsCache).not.toHaveBeenCalled();
  });
  it("SR-44 maps to settings.security and permits a scoped security admin", async () => {
    expect(SETTINGS_FIELD_GRANT.mcpConnectorMode).toBe("settings.security");
    mocks.callerAdminGrants.mockResolvedValue(["page:settings", "settings.security"] satisfies AdminGrant[]);
    expect((await PATCH(request({ mcpConnectorMode: "ADMIN" }))).status).toBe(200);
    expect((await (await GET(request())).json()).mcpConnectorMode).toBe("OFF");
  });
  it("does not disclose the mode to admins without the read grant", async () => {
    mocks.callerAdminGrants.mockResolvedValue(["page:settings", "settings.ops"]);
    expect(await (await GET(request())).json()).not.toHaveProperty("mcpConnectorMode");
  });
});
