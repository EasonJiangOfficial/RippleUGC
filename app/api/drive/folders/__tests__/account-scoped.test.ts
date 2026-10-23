import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const h = vi.hoisted(() => ({ folders: vi.fn(), token: vi.fn(), get: vi.fn() }));
vi.mock("@/lib/plan", () => ({ requireSoftwareFeatureUser: async () => ({ userId: "creator" }) }));
vi.mock("@/lib/prisma", () => ({ prisma: { driveWatchFolder: { findMany: h.folders } } }));
vi.mock("@/lib/drive/access-token", () => ({ getValidDriveAccessToken: h.token, DriveNotConnectedError: class extends Error {} }));
vi.mock("axios", () => ({ default: { get: h.get } }));
import { GET } from "../route";
const rows = ["first", "second"].map(id => ({ id, driveAccessToken: `encrypted-${id}` }));
beforeEach(() => {
  vi.clearAllMocks();
  h.folders.mockImplementation(async ({ where }) => rows.filter(row => !where.id || row.id === where.id));
  h.token.mockImplementation(async id => `token-${id}`);
  h.get.mockResolvedValue({ data: { files: [] } });
});
it("uses the selected folder's independent Google credentials", async () => {
  const response = await GET(new NextRequest("http://localhost/api/drive/folders?campaignId=deal&watchFolderId=second"));
  expect(response.status).toBe(200);
  expect(h.token).toHaveBeenCalledWith("second");
  expect(h.get).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ headers: { Authorization: "Bearer token-second" } }));
  expect(h.folders).toHaveBeenCalledWith({ where: { id: "second", campaignId: "deal", userId: "creator", campaign: { userId: "creator" } }, take: 2 });
});
it("requires selection on a multi-folder deal before contacting Google", async () => {
  expect((await GET(new NextRequest("http://localhost/api/drive/folders?campaignId=deal"))).status).toBe(409);
  expect(h.token).not.toHaveBeenCalled();
  expect(h.get).not.toHaveBeenCalled();
});
it("refuses an unknown or foreign folder before credential resolution", async () => {
  expect((await GET(new NextRequest("http://localhost/api/drive/folders?campaignId=deal&watchFolderId=foreign"))).status).toBe(404);
  expect(h.token).not.toHaveBeenCalled();
});
