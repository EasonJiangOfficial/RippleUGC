/**
 * Org resources — mutation behaviour with a fake prisma that ASSERTS on the
 * `where` clause it receives.
 *
 * Why the where-clause assertions matter: a review proved that deleting
 * `brandId: orgId` from assertFolderInOrg / listFolderContents / deleteResource /
 * listAllOrgResources left the whole suite green — a cross-tenant destructive
 * delete with no coverage. Every org-scoped query below is pinned.
 *
 * Also covers:
 *  - deleteFolder's subtree recursion (3-deep) and the exact batch of storage
 *    keys it removes;
 *  - the attachment gate: a delete that would strip live lesson/roadmap
 *    attachments is REFUSED (409-shaped `blocked`) unless explicitly confirmed;
 *  - that the storage keys deleted are derived from rows ACTUALLY removed, so a
 *    resource moved out of the subtree can never lose its bytes;
 *  - folder move: cycle + self-parent rejection, cross-org parent rejection;
 *  - the breadcrumb walk terminates even if the table contains a cycle.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  orgResourceFolder: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
  orgResource: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    deleteMany: vi.fn(),
  },
  lessonOrgResource: { count: vi.fn() },
  roadmapStepOrgResource: { count: vi.fn() },
  // deleteFolder/deleteResource take a `SELECT … FOR UPDATE` inside their
  // transaction so the blast-radius gate cannot be evaluated against state the
  // cascade does not act on (2026-07-30, review B2/B3). Present so the fake can
  // execute that shape; no assertion below depends on it.
  $queryRaw: vi.fn(),
  $transaction: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockStorage = vi.hoisted(() => ({
  createSignedDownloadUrl: vi.fn(),
  createSignedUploadUrl: vi.fn(),
  deleteStorageObject: vi.fn(),
  deleteStorageObjects: vi.fn(),
  headObject: vi.fn(),
  uploadBuffer: vi.fn(),
}));
vi.mock("@/lib/storage", () => mockStorage);

import {
  countOrgResourceAttachments,
  createFileResourceFromUpload,
  createOrgResourceUploadTarget,
  deleteFolder,
  deleteResource,
  listAllOrgResources,
  listFolderContents,
  renameFolder,
} from "@/lib/org/resources";

const ORG = "org-A";

/** Every where clause any fake delegate received, for tenant-scope assertions. */
function whereClausesFor(fn: { mock: { calls: unknown[][] } }): unknown[] {
  return fn.mock.calls.map((c) => (c[0] as { where?: unknown })?.where);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockStorage.createSignedDownloadUrl.mockResolvedValue("https://signed.example/x");
  mockStorage.createSignedUploadUrl.mockResolvedValue("https://signed.example/put");
  mockStorage.deleteStorageObjects.mockResolvedValue({ deleted: 0, errors: [] });
  mockPrisma.lessonOrgResource.count.mockResolvedValue(0);
  mockPrisma.roadmapStepOrgResource.count.mockResolvedValue(0);
  mockPrisma.$queryRaw.mockResolvedValue([]);
  // Interactive transaction: hand the callback the same asserting delegates.
  mockPrisma.$transaction.mockImplementation(
    async (fn: (tx: typeof mockPrisma) => Promise<unknown>) => fn(mockPrisma),
  );
});

describe("tenant scoping (every org-scoped read/write carries brandId)", () => {
  it("listAllOrgResources filters by brandId", async () => {
    mockPrisma.orgResource.findMany.mockResolvedValue([]);
    await listAllOrgResources(ORG);
    expect(whereClausesFor(mockPrisma.orgResource.findMany)).toEqual([
      { brandId: ORG },
    ]);
  });

  it("listFolderContents scopes the folder lookup, folder list and resource list", async () => {
    mockPrisma.orgResourceFolder.findFirst.mockResolvedValue({
      id: "f1",
      name: "Kit",
      parentId: null,
    });
    mockPrisma.orgResourceFolder.findMany.mockResolvedValue([]);
    mockPrisma.orgResource.findMany.mockResolvedValue([]);

    await listFolderContents(ORG, "f1");

    for (const where of whereClausesFor(mockPrisma.orgResourceFolder.findFirst)) {
      expect(where).toMatchObject({ brandId: ORG });
    }
    expect(whereClausesFor(mockPrisma.orgResourceFolder.findMany)).toEqual([
      { brandId: ORG, parentId: "f1" },
    ]);
    expect(whereClausesFor(mockPrisma.orgResource.findMany)).toEqual([
      { brandId: ORG, folderId: "f1" },
    ]);
  });

  it("deleteResource looks the row up scoped by brandId and never deletes cross-tenant", async () => {
    mockPrisma.orgResource.findFirst.mockResolvedValue(null);
    const res = await deleteResource(ORG, "r-other-org");
    expect(res).toEqual({ error: "Resource not found" });
    expect(whereClausesFor(mockPrisma.orgResource.findFirst)).toEqual([
      { id: "r-other-org", brandId: ORG },
    ]);
    expect(mockPrisma.orgResource.delete).not.toHaveBeenCalled();
    expect(mockStorage.deleteStorageObjects).not.toHaveBeenCalled();
  });

  it("deleteFolder refuses a folder id belonging to another org", async () => {
    mockPrisma.orgResourceFolder.findFirst.mockResolvedValue(null);
    const res = await deleteFolder(ORG, "f-other-org");
    expect(res).toEqual({ error: "Folder not found" });
    expect(whereClausesFor(mockPrisma.orgResourceFolder.findFirst)).toEqual([
      { id: "f-other-org", brandId: ORG },
    ]);
    expect(mockPrisma.orgResourceFolder.delete).not.toHaveBeenCalled();
  });

  it("renameFolder refuses a folder id belonging to another org", async () => {
    mockPrisma.orgResourceFolder.findFirst.mockResolvedValue(null);
    const res = await renameFolder(ORG, "f-other-org", { name: "x" });
    expect(res).toEqual({ error: "Folder not found" });
    expect(mockPrisma.orgResourceFolder.update).not.toHaveBeenCalled();
  });
});

describe("deleteFolder subtree recursion", () => {
  /** f1 > f2 > f3, plus f9 in a different branch that must NOT be touched. */
  function stubTree() {
    mockPrisma.orgResourceFolder.findFirst.mockResolvedValue({ id: "f1" });
    mockPrisma.orgResourceFolder.findMany.mockResolvedValue([
      { id: "f1", parentId: null },
      { id: "f2", parentId: "f1" },
      { id: "f3", parentId: "f2" },
      { id: "f9", parentId: null },
    ]);
  }

  it("collects storage paths 3 levels deep and batches ONE delete call", async () => {
    stubTree();
    const rows = [
      { id: "r1", storagePath: "org-resources/org-A/r1/a.pdf" },
      { id: "r2", storagePath: "org-resources/org-A/r2/b.png" },
      { id: "r3", storagePath: "org-resources/org-A/r3/c.mp4" },
      { id: "r4", storagePath: null }, // a LINK — no bytes
    ];
    mockPrisma.orgResource.findMany.mockResolvedValue(rows);
    mockPrisma.orgResource.deleteMany.mockResolvedValue({ count: 4 });
    mockPrisma.orgResourceFolder.delete.mockResolvedValue({ id: "f1" });

    const res = await deleteFolder(ORG, "f1", { confirmDetach: true });
    expect(res).toMatchObject({ ok: true });

    // The subtree query must cover f1, f2 and f3 — and NOT f9.
    const where = whereClausesFor(mockPrisma.orgResource.findMany)[0] as {
      brandId: string;
      folderId: { in: string[] };
    };
    expect(where.brandId).toBe(ORG);
    expect([...where.folderId.in].sort()).toEqual(["f1", "f2", "f3"]);

    // Fix 3 — ONE batched storage call, not N individual ones.
    expect(mockStorage.deleteStorageObject).not.toHaveBeenCalled();
    expect(mockStorage.deleteStorageObjects).toHaveBeenCalledTimes(1);
    expect(mockStorage.deleteStorageObjects.mock.calls[0][0]).toEqual([
      "org-resources/org-A/r1/a.pdf",
      "org-resources/org-A/r2/b.png",
      "org-resources/org-A/r3/c.mp4",
    ]);
  });

  it("deletes the resource rows EXPLICITLY by the ids whose bytes it removes", async () => {
    stubTree();
    mockPrisma.orgResource.findMany.mockResolvedValue([
      { id: "r1", storagePath: "org-resources/org-A/r1/a.pdf" },
    ]);
    mockPrisma.orgResource.deleteMany.mockResolvedValue({ count: 1 });
    mockPrisma.orgResourceFolder.delete.mockResolvedValue({ id: "f1" });

    await deleteFolder(ORG, "f1", { confirmDetach: true });

    // Fix 3 — the paths deleted must come from rows this call actually removed,
    // so a row that survives can never be left pointing at absent bytes.
    expect(mockPrisma.orgResource.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ["r1"] } },
    });
    expect(mockPrisma.$transaction).toHaveBeenCalled();
  });

  it("makes no storage call when the subtree holds only links", async () => {
    stubTree();
    mockPrisma.orgResource.findMany.mockResolvedValue([
      { id: "r4", storagePath: null },
    ]);
    mockPrisma.orgResource.deleteMany.mockResolvedValue({ count: 1 });
    mockPrisma.orgResourceFolder.delete.mockResolvedValue({ id: "f1" });

    await deleteFolder(ORG, "f1", { confirmDetach: true });
    expect(mockStorage.deleteStorageObjects).not.toHaveBeenCalled();
  });

  it("terminates on a folder cycle instead of spinning", async () => {
    mockPrisma.orgResourceFolder.findFirst.mockResolvedValue({ id: "f1" });
    // f1 -> f2 -> f1 : a DB-level cycle.
    mockPrisma.orgResourceFolder.findMany.mockResolvedValue([
      { id: "f1", parentId: "f2" },
      { id: "f2", parentId: "f1" },
    ]);
    mockPrisma.orgResource.findMany.mockResolvedValue([]);
    mockPrisma.orgResource.deleteMany.mockResolvedValue({ count: 0 });
    mockPrisma.orgResourceFolder.delete.mockResolvedValue({ id: "f1" });

    const res = await deleteFolder(ORG, "f1", { confirmDetach: true });
    expect(res).toMatchObject({ ok: true });
  });
});

describe("attachment gate (fix 2)", () => {
  function stubSingleResource() {
    mockPrisma.orgResource.findFirst.mockResolvedValue({
      id: "r1",
      storagePath: "org-resources/org-A/r1/a.pdf",
    });
  }

  it("counts lesson + step attachments scoped to the doomed resource ids", async () => {
    mockPrisma.lessonOrgResource.count.mockResolvedValue(3);
    mockPrisma.roadmapStepOrgResource.count.mockResolvedValue(1);

    const counts = await countOrgResourceAttachments(["r1", "r2"]);
    expect(counts).toEqual({ lessons: 3, steps: 1, total: 4 });
    expect(mockPrisma.lessonOrgResource.count).toHaveBeenCalledWith({
      where: { resourceId: { in: ["r1", "r2"] } },
    });
    expect(mockPrisma.roadmapStepOrgResource.count).toHaveBeenCalledWith({
      where: { resourceId: { in: ["r1", "r2"] } },
    });
  });

  it("short-circuits with no query for an empty id set", async () => {
    expect(await countOrgResourceAttachments([])).toEqual({
      lessons: 0,
      steps: 0,
      total: 0,
    });
    expect(mockPrisma.lessonOrgResource.count).not.toHaveBeenCalled();
  });

  it("REFUSES to delete an attached resource without confirmation", async () => {
    stubSingleResource();
    mockPrisma.lessonOrgResource.count.mockResolvedValue(3);
    mockPrisma.roadmapStepOrgResource.count.mockResolvedValue(1);

    const res = await deleteResource(ORG, "r1");
    expect(res).toEqual({ blocked: { lessons: 3, steps: 1, total: 4 } });
    // Nothing destroyed — not the row, not the bytes.
    expect(mockPrisma.orgResource.delete).not.toHaveBeenCalled();
    expect(mockStorage.deleteStorageObjects).not.toHaveBeenCalled();
  });

  it("proceeds on explicit confirmation and reports what was detached", async () => {
    stubSingleResource();
    mockPrisma.lessonOrgResource.count.mockResolvedValue(3);
    mockPrisma.roadmapStepOrgResource.count.mockResolvedValue(1);
    mockPrisma.orgResource.delete.mockResolvedValue({ id: "r1" });

    const res = await deleteResource(ORG, "r1", { confirmDetach: true });
    expect(res).toMatchObject({
      ok: true,
      attachments: { lessons: 3, steps: 1, total: 4 },
    });
    expect(mockPrisma.orgResource.delete).toHaveBeenCalledWith({
      where: { id: "r1" },
    });
    expect(mockStorage.deleteStorageObjects).toHaveBeenCalledWith([
      "org-resources/org-A/r1/a.pdf",
    ]);
  });

  it("deletes an UNattached resource with no confirmation needed", async () => {
    stubSingleResource();
    mockPrisma.orgResource.delete.mockResolvedValue({ id: "r1" });
    const res = await deleteResource(ORG, "r1");
    expect(res).toMatchObject({ ok: true });
  });

  it("REFUSES a folder delete that would strip attachments, before any write", async () => {
    mockPrisma.orgResourceFolder.findFirst.mockResolvedValue({ id: "f1" });
    mockPrisma.orgResourceFolder.findMany.mockResolvedValue([
      { id: "f1", parentId: null },
      { id: "f2", parentId: "f1" },
    ]);
    mockPrisma.orgResource.findMany.mockResolvedValue([
      { id: "r1", storagePath: "org-resources/org-A/r1/a.pdf" },
    ]);
    mockPrisma.lessonOrgResource.count.mockResolvedValue(2);
    mockPrisma.roadmapStepOrgResource.count.mockResolvedValue(0);

    const res = await deleteFolder(ORG, "f1");
    expect(res).toEqual({ blocked: { lessons: 2, steps: 0, total: 2 } });
    expect(mockPrisma.orgResourceFolder.delete).not.toHaveBeenCalled();
    expect(mockPrisma.orgResource.deleteMany).not.toHaveBeenCalled();
    expect(mockStorage.deleteStorageObjects).not.toHaveBeenCalled();
  });
});

describe("folder move (fix 4)", () => {
  it("writes parentId through to the update", async () => {
    mockPrisma.orgResourceFolder.findFirst
      // 1: the folder being moved
      .mockResolvedValueOnce({ id: "f1" })
      // 2: assertFolderInOrg(f2)
      .mockResolvedValueOnce({ id: "f2" })
      // 3+: ancestor walk from f2 -> root
      .mockResolvedValueOnce({ id: "f2", parentId: null });
    mockPrisma.orgResourceFolder.update.mockResolvedValue({
      id: "f1",
      name: "Kit",
      parentId: "f2",
      sortOrder: 0,
      createdAt: new Date(0),
    });

    const res = await renameFolder(ORG, "f1", { parentId: "f2" });
    expect(res).toMatchObject({ folder: { parentId: "f2" } });
    expect(mockPrisma.orgResourceFolder.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "f1" },
        data: { parentId: "f2" },
      }),
    );
  });

  it("moves a folder to the root with parentId: null", async () => {
    mockPrisma.orgResourceFolder.findFirst.mockResolvedValue({ id: "f1" });
    mockPrisma.orgResourceFolder.update.mockResolvedValue({
      id: "f1",
      name: "Kit",
      parentId: null,
      sortOrder: 0,
      createdAt: new Date(0),
    });
    const res = await renameFolder(ORG, "f1", { parentId: null });
    expect(res).toMatchObject({ folder: { parentId: null } });
    expect(mockPrisma.orgResourceFolder.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { parentId: null } }),
    );
  });

  it("rejects moving a folder into itself", async () => {
    mockPrisma.orgResourceFolder.findFirst.mockResolvedValue({ id: "f1" });
    const res = await renameFolder(ORG, "f1", { parentId: "f1" });
    expect(res).toMatchObject({ error: expect.stringMatching(/itself/i) });
    expect(mockPrisma.orgResourceFolder.update).not.toHaveBeenCalled();
  });

  it("rejects moving a folder under its own descendant (cycle)", async () => {
    // f1 is the folder being moved; f3's ancestor chain is f3 -> f2 -> f1.
    mockPrisma.orgResourceFolder.findFirst.mockImplementation(
      (args: { where: { id: string; brandId: string } }) => {
        expect(args.where.brandId).toBe(ORG);
        const parents: Record<string, string | null> = {
          f1: null,
          f2: "f1",
          f3: "f2",
        };
        const id = args.where.id;
        if (!(id in parents)) return Promise.resolve(null);
        return Promise.resolve({ id, parentId: parents[id], name: id });
      },
    );

    const res = await renameFolder(ORG, "f1", { parentId: "f3" });
    expect(res).toMatchObject({
      error: expect.stringMatching(/subfolder|descendant/i),
    });
    expect(mockPrisma.orgResourceFolder.update).not.toHaveBeenCalled();
  });

  it("rejects a parent folder owned by another org", async () => {
    mockPrisma.orgResourceFolder.findFirst
      .mockResolvedValueOnce({ id: "f1" }) // the folder being moved
      .mockResolvedValueOnce(null); // assertFolderInOrg(other-org parent) misses
    const res = await renameFolder(ORG, "f1", { parentId: "f-other-org" });
    expect(res).toEqual({ error: "Folder not found" });
    expect(mockPrisma.orgResourceFolder.update).not.toHaveBeenCalled();
  });
});

describe("breadcrumb walk is cycle-safe (fix 4)", () => {
  it("terminates when the folder table contains a cycle", async () => {
    let calls = 0;
    mockPrisma.orgResourceFolder.findFirst.mockImplementation(
      (args: { where: { id: string } }) => {
        calls += 1;
        // f1 -> f2 -> f1 -> ... forever, unless the walk guards itself.
        const parents: Record<string, string> = { f1: "f2", f2: "f1" };
        return Promise.resolve({
          id: args.where.id,
          name: args.where.id,
          parentId: parents[args.where.id] ?? null,
        });
      },
    );
    mockPrisma.orgResourceFolder.findMany.mockResolvedValue([]);
    mockPrisma.orgResource.findMany.mockResolvedValue([]);

    const res = await listFolderContents(ORG, "f1");
    expect(res).not.toBeNull();
    // The unguarded `while (cursor)` spun >5000 times in review.
    expect(calls).toBeLessThan(200);
  });
});

describe("presigned upload (fix 1)", () => {
  it("mints a server-derived key under org-resources/{orgId}/ and never trusts a client key", async () => {
    const res = await createOrgResourceUploadTarget({
      orgId: ORG,
      folderId: null,
      filename: "My Deck!!.pdf",
      contentType: "application/pdf",
      sizeBytes: 12 * 1024 * 1024,
    });
    expect("uploadUrl" in res).toBe(true);
    const target = res as { uploadUrl: string; storagePath: string };
    expect(target.storagePath.startsWith(`org-resources/${ORG}/`)).toBe(true);
    // Spaces are allowed in the sanitizer's char class; `!!` collapses to `_`.
    expect(target.storagePath.endsWith("/My Deck_.pdf")).toBe(true);
    // …and the key is exactly `{prefix}/{orgId}/{cuid}/{safeName}`.
    expect(target.storagePath.split("/")).toHaveLength(4);
    // The declared size is the THIRD argument, and it is not decoration: it is
    // bound into the signature, so the 100 MB / 500 MB caps constrain the actual
    // PUT rather than only the clients that choose to be honest about it
    // (2026-07-30, review B5).
    expect(mockStorage.createSignedUploadUrl).toHaveBeenCalledWith(
      target.storagePath,
      "application/pdf",
      12 * 1024 * 1024,
    );
  });

  it("rejects a 12MB PDF no longer — the 4.5MB proxy cap is gone", async () => {
    const res = await createOrgResourceUploadTarget({
      orgId: ORG,
      folderId: null,
      filename: "big.pdf",
      contentType: "application/pdf",
      sizeBytes: 12 * 1024 * 1024,
    });
    expect("uploadUrl" in res).toBe(true);
  });

  it("still enforces the MIME allowlist and the size cap server-side", async () => {
    const bad = await createOrgResourceUploadTarget({
      orgId: ORG,
      folderId: null,
      filename: "x.zip",
      contentType: "application/zip",
      sizeBytes: 10,
    });
    expect(bad).toEqual({ error: "Unsupported file type" });

    const huge = await createOrgResourceUploadTarget({
      orgId: ORG,
      folderId: null,
      filename: "x.pdf",
      contentType: "application/pdf",
      sizeBytes: 200 * 1024 * 1024, // over the 100MB image/pdf cap
    });
    expect(huge).toEqual({ error: "File too large" });
    expect(mockStorage.createSignedUploadUrl).not.toHaveBeenCalled();
  });

  it("creates NO row when the browser upload never landed in S3", async () => {
    mockStorage.headObject.mockResolvedValue(null);
    const res = await createFileResourceFromUpload({
      orgId: ORG,
      userId: "u1",
      folderId: null,
      title: "Deck",
      storagePath: `org-resources/${ORG}/abc/deck.pdf`,
    });
    expect(res).toEqual({ error: "Upload not found" });
    expect(mockPrisma.orgResource.create).not.toHaveBeenCalled();
  });

  it("refuses a client-supplied key pointing outside this org's prefix", async () => {
    const res = await createFileResourceFromUpload({
      orgId: ORG,
      userId: "u1",
      folderId: null,
      title: "Deck",
      storagePath: "org-resources/org-VICTIM/abc/deck.pdf",
    });
    expect(res).toEqual({ error: "Invalid upload path" });
    expect(mockStorage.headObject).not.toHaveBeenCalled();
    expect(mockPrisma.orgResource.create).not.toHaveBeenCalled();
  });

  it("enforces the size cap against the ACTUAL object, not the client's claim", async () => {
    mockStorage.headObject.mockResolvedValue({
      contentLength: 200 * 1024 * 1024,
      contentType: "application/pdf",
    });
    const res = await createFileResourceFromUpload({
      orgId: ORG,
      userId: "u1",
      folderId: null,
      title: "Deck",
      storagePath: `org-resources/${ORG}/abc/deck.pdf`,
    });
    expect(res).toEqual({ error: "File too large" });
    expect(mockPrisma.orgResource.create).not.toHaveBeenCalled();
    // The oversized bytes must not be left behind.
    expect(mockStorage.deleteStorageObjects).toHaveBeenCalledWith([
      `org-resources/${ORG}/abc/deck.pdf`,
    ]);
  });

  it("records the row once the bytes are confirmed present", async () => {
    mockStorage.headObject.mockResolvedValue({
      contentLength: 12 * 1024 * 1024,
      contentType: "application/pdf",
    });
    mockPrisma.orgResourceFolder.findFirst.mockResolvedValue({ id: "f1" });
    mockPrisma.orgResource.create.mockImplementation(
      (args: { data: Record<string, unknown> }) =>
        Promise.resolve({
          ...args.data,
          url: null,
          sortOrder: 0,
          createdAt: new Date(0),
          updatedAt: new Date(0),
        }),
    );

    const res = await createFileResourceFromUpload({
      orgId: ORG,
      userId: "u1",
      folderId: "f1",
      title: "Brand deck",
      storagePath: `org-resources/${ORG}/abc/deck.pdf`,
    });
    expect("resource" in res).toBe(true);
    const created = mockPrisma.orgResource.create.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(created.data).toMatchObject({
      brandId: ORG,
      folderId: "f1",
      kind: "PDF",
      title: "Brand deck",
      storagePath: `org-resources/${ORG}/abc/deck.pdf`,
      mimeType: "application/pdf",
      filename: "deck.pdf",
      createdById: "u1",
    });
  });
});
