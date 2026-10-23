import { beforeEach, expect, it, vi } from "vitest";
const read = vi.hoisted(() => vi.fn());
const readMany = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: { editRequest: { findFirst: read, findMany: readMany } } }));
import { getCreatorEditRequest, listCreatorEditRequests } from "@/lib/editor/creator-requests";
beforeEach(() => read.mockReset());
it("queries the request ID and creator together; a miss never reads or signs media", async () => {
  read.mockResolvedValue(null);
  expect(await getCreatorEditRequest("owner", "other-request")).toBeNull();
  expect(read).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "other-request", creatorUserId: "owner" } }));
});
it("returns an unlinked request through the existing DTO without altering original notes", async () => {
  read.mockResolvedValue({ id: "own", status: "CANCELLED", cancelReason: "CREATOR", creatorUserId: "owner", notes: "  Original\n directions  ", deliveredAssetPath: null,
    scheduledPostId: null, editor: null, assets: [], revisions: [], _count: { revisions: 0 } });
  const result = await getCreatorEditRequest("owner", "own");
  expect(result).toMatchObject({ id: "own", notes: "  Original\n directions  ", scheduledPostId: null, hasDelivery: false });
});

it("filters unlinked rows in the owner query before the existing cap", async () => {
  readMany.mockResolvedValue([]);
  await listCreatorEditRequests("owner", { unlinkedOnly: true });
  expect(readMany).toHaveBeenCalledWith(expect.objectContaining({ where: { creatorUserId: "owner", scheduledPostId: null }, take: 100 }));
});
it("preserves the existing all-request query for default callers", async () => {
  readMany.mockResolvedValue([]);
  await listCreatorEditRequests("owner");
  expect(readMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: { creatorUserId: "owner" }, take: 100 }));
});
