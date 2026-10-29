import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const h = vi.hoisted(() => ({ folders: vi.fn(), update: vi.fn(), remove: vi.fn(), release: vi.fn(), locks: [] as string[] }));
vi.mock("@/lib/prisma", () => {
  const prisma = {
    campaign: { findFirst: vi.fn(async () => ({ id: "deal", userId: "creator", fulfilment: "NORMAL" })) },
    driveWatchFolder: { findMany: h.folders, update: h.update, delete: h.remove },
    scheduledPost: { updateMany: h.release },
    $queryRaw: vi.fn(async (sql: TemplateStringsArray, id: string) => { h.locks.push(`${sql[0].match(/FROM "(\w+)"/)?.[1]}:${id}`); return []; }),
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  return { prisma };
});
vi.mock("@/lib/session", () => ({ requireSession: vi.fn(async () => ({ userId: "creator" })) }));
vi.mock("@/lib/plan", () => ({ requireSoftwareFeatureUser: vi.fn(async () => ({ userId: "creator" })) }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn(async () => ({ actingUserId: "creator" })) }));
import { DELETE, GET, PATCH } from "../route";
const params = { params: Promise.resolve({ id: "deal" }) };
const rows = ["jay", "vo"].map(id => ({ id, userId: "creator", campaignId: "deal", folderName: id, folderId: id, isActive: true, postToAccountIds: [id + "-ig", id + "-tt", id + "-yt"], rawFolderId: null, readyFolderId: null, premiumRail: null, swelloUseAccountDefaults: null, igFacebookCrosspost: null, swelloTrialReel: null, tiktokSoundUrl: null }));
beforeEach(() => {
  vi.clearAllMocks();
  h.locks.length = 0;
  h.folders.mockImplementation(async ({ where, select }) => rows.filter(row => !where.id || row.id === where.id).map(row => select ? { id: row.id, folderName: row.folderName, isActive: row.isActive } : row));
  h.update.mockResolvedValue({ ...rows[1], isActive: false });
});
function request(query = "", method = "GET") {
  return new NextRequest(`http://localhost/api/campaigns/deal/drive-watch${query}`, { method, ...(method === "PATCH" ? { body: JSON.stringify({ isActive: false }) } : {}) });
}
it("lists both folder identities without credentials or private settings", async () => {
  const response = await GET(request("?list=1"), params);
  expect(await response.json()).toEqual(rows.map(({ id, folderName, isActive }) => ({ id, folderName, isActive })));
});
it("requires selection for ambiguous legacy reads and writes", async () => {
  for (const [handler, method] of [[GET, "GET"], [PATCH, "PATCH"], [DELETE, "DELETE"]] as const) {
    const response = await handler(request("", method), params);
    expect(response.status).toBe(409);
  }
  expect(h.update).not.toHaveBeenCalled();
  expect(h.remove).not.toHaveBeenCalled();
});
it("loads exactly the selected target set", async () => {
  const response = await GET(request("?watchFolderId=vo"), params);
  expect((await response.json()).postToAccountIds).toEqual(["vo-ig", "vo-tt", "vo-yt"]);
  expect(h.folders).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "vo", campaignId: "deal", userId: "creator" } }));
});
it("pauses just the selected folder and retains credential and consent guards", async () => {
  expect((await PATCH(request("?watchFolderId=vo", "PATCH"), params)).status).toBe(200);
  expect(h.update).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: "vo", campaignId: "deal" }), data: { isActive: false } }));
});
it("deletes just the selected folder, and hands its unfilled rows back to the deal's queue first", async () => {
  expect((await DELETE(request("?watchFolderId=vo", "DELETE"), params)).status).toBe(200);
  expect(h.remove).toHaveBeenCalledWith({ where: { id: "vo", campaignId: "deal" } });
  // The import / daily-row lock order, then the release, then the delete, in one transaction.
  expect(h.locks).toEqual(["User:creator", "Campaign:deal", "DriveWatchFolder:vo"]);
  expect(h.release).toHaveBeenCalledWith({
    where: { userId: "creator", campaignId: "deal", driveWatchFolderId: "vo", videoId: null, status: "SCHEDULED" },
    data: { driveWatchFolderId: null },
  });
  expect(h.release.mock.invocationCallOrder[0]).toBeLessThan(h.remove.mock.invocationCallOrder[0]);
});
it("rejects another deal's folder with a neutral404", async () => {
  expect((await PATCH(request("?watchFolderId=foreign", "PATCH"), params)).status).toBe(404);
  expect(h.update).not.toHaveBeenCalled();
});
