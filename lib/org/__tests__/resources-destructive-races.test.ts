/**
 * Org Resources — the three destructive-delete races a cross-model review
 * (GPT-5.6, 2026-07-30) found in the blast-radius gate.
 *
 * The gate itself was already there. What was missing is that it was evaluated
 * against a DIFFERENT database state than the delete acted on:
 *
 *  B2 `deleteFolder` — the subtree ids and the attachment count were snapshotted
 *      BEFORE the transaction, but the delete cascades through the folder's
 *      CURRENT subtree. Move a sibling folder full of attached resources under
 *      the doomed folder in between and the cascade takes them with no 409, with
 *      `deletedResourceCount: 0`, and their S3 objects orphaned (their paths were
 *      never in the snapshot, so nothing even logs them).
 *
 *  B3 `deleteResource` — the count and the delete were two separate statements
 *      with no lock between them. Attach the resource to a lesson in between and
 *      the delete cascades the brand-new join and destroys the bytes without
 *      `confirm=1` ever being asked for.
 *
 *  B4 `createFileResourceFromUpload` — confirmation consumed no server-side
 *      claim and `OrgResource.storagePath` was not unique, so a retried confirm
 *      (lost response, double-click, client retry) minted a SECOND row over the
 *      same S3 object. Deleting either "unattached" row destroyed the bytes the
 *      other one still pointed at.
 *
 * The fix for B2/B3 is a `SELECT … FOR UPDATE` taken inside the transaction —
 * the same idiom `app/api/posts/_group-lock.ts` already uses in this codebase.
 * A concurrent folder move blocks on the folder row lock; a concurrent attach
 * blocks because inserting a row with a FK reference takes `FOR KEY SHARE` on
 * the referenced `OrgResource` row, which conflicts with `FOR UPDATE`. Either
 * the racing write lands first and the re-read under the lock SEES it, or it
 * lands after and fails its FK against a row that is gone. There is no ordering
 * left in which the gate is evaluated against state the delete does not act on.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  orgResourceFolder: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    delete: vi.fn(),
  },
  orgResource: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    delete: vi.fn(),
    deleteMany: vi.fn(),
  },
  lessonOrgResource: { count: vi.fn() },
  roadmapStepOrgResource: { count: vi.fn() },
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
}));
vi.mock("@/lib/storage", () => mockStorage);

import {
  createFileResourceFromUpload,
  deleteFolder,
  deleteResource,
} from "@/lib/org/resources";

const ORG = "org-A";

/** Raw SQL text of every `$queryRaw` the code issued, joined per call. */
function rawSql(): string[] {
  return mockPrisma.$queryRaw.mock.calls.map((c) =>
    Array.isArray(c[0]) ? (c[0] as string[]).join("?") : String(c[0]),
  );
}

/**
 * True while the code under test is inside its `$transaction` callback.
 *
 * This is what makes the race tests non-vacuous rather than a re-statement of
 * the implementation. The racing writer (a folder move, an attach) commits
 * BETWEEN the old code's pre-transaction read and its transaction — so the
 * fixtures below serve the PRE-race state to any read taken outside the
 * transaction and the POST-race state to any read taken inside it. Code that
 * decides on a read outside the transaction therefore sees "nothing attached"
 * and proceeds; code that decides under the lock sees the truth and refuses.
 */
let inTx = false;

beforeEach(() => {
  vi.clearAllMocks();
  inTx = false;
  mockStorage.deleteStorageObjects.mockResolvedValue({ deleted: 0, errors: [] });
  mockPrisma.lessonOrgResource.count.mockResolvedValue(0);
  mockPrisma.roadmapStepOrgResource.count.mockResolvedValue(0);
  mockPrisma.$queryRaw.mockResolvedValue([]);
  mockPrisma.$transaction.mockImplementation(
    async (fn: (tx: typeof mockPrisma) => Promise<unknown>) => {
      inTx = true;
      try {
        return await fn(mockPrisma);
      } finally {
        inTx = false;
      }
    },
  );
});

describe("B2 — deleteFolder's blast-radius gate sees the state the delete acts on", () => {
  /**
   * First folder read: F is empty, sibling D lives at the root.
   * Second folder read (the one taken under the lock, inside the transaction):
   * D has been moved under F, so the cascade is about to take D's resources.
   */
  function stubConcurrentMoveUnderF() {
    mockPrisma.orgResourceFolder.findFirst.mockResolvedValue({ id: "F" });
    mockPrisma.orgResourceFolder.findMany.mockImplementation(() =>
      Promise.resolve(
        inTx
          ? [
              { id: "F", parentId: null },
              { id: "D", parentId: "F" }, // the move has landed
            ]
          : [
              { id: "F", parentId: null },
              { id: "D", parentId: null }, // …not yet
            ],
      ),
    );
    // Only the locked subtree contains D's attached resource R.
    mockPrisma.orgResource.findMany.mockImplementation(
      (args: { where: { folderId: { in: string[] } } }) =>
        Promise.resolve(
          args.where.folderId.in.includes("D")
            ? [{ id: "R", storagePath: "org-resources/org-A/R/a.pdf" }]
            : [],
        ),
    );
    mockPrisma.lessonOrgResource.count.mockImplementation(
      (args: { where: { resourceId: { in: string[] } } }) =>
        Promise.resolve(args.where.resourceId.in.includes("R") ? 1 : 0),
    );
  }

  it("BLOCKS the delete when the folder that moved in carries attachments", async () => {
    stubConcurrentMoveUnderF();

    const res = await deleteFolder(ORG, "F");

    expect(res).toEqual({ blocked: { lessons: 1, steps: 0, total: 1 } });
    expect(mockPrisma.orgResourceFolder.delete).not.toHaveBeenCalled();
    expect(mockPrisma.orgResource.deleteMany).not.toHaveBeenCalled();
    expect(mockStorage.deleteStorageObjects).not.toHaveBeenCalled();
  });

  it("removes the bytes of the resources that moved IN, not of a stale snapshot", async () => {
    stubConcurrentMoveUnderF();
    mockPrisma.orgResource.deleteMany.mockResolvedValue({ count: 1 });
    mockPrisma.orgResourceFolder.delete.mockResolvedValue({ id: "F" });

    const res = await deleteFolder(ORG, "F", { confirmDetach: true });

    expect(res).toMatchObject({
      ok: true,
      deletedResourceCount: 1,
      attachments: { lessons: 1, steps: 0, total: 1 },
    });
    // R came from the LOCKED re-read. A snapshot taken before the move would
    // have reported 0 resources and orphaned R's object in S3 forever.
    expect(mockPrisma.orgResource.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ["R"] } },
    });
    expect(mockStorage.deleteStorageObjects).toHaveBeenCalledWith([
      "org-resources/org-A/R/a.pdf",
    ]);
  });

  it("locks this org's folder rows FOR UPDATE inside the transaction", async () => {
    stubConcurrentMoveUnderF();
    mockPrisma.orgResource.deleteMany.mockResolvedValue({ count: 1 });
    mockPrisma.orgResourceFolder.delete.mockResolvedValue({ id: "F" });

    await deleteFolder(ORG, "F", { confirmDetach: true });

    const locks = rawSql().filter((s) => /FOR UPDATE/i.test(s));
    expect(locks.some((s) => /"OrgResourceFolder"/.test(s))).toBe(true);
    expect(locks.some((s) => /"OrgResource"/.test(s))).toBe(true);
    expect(mockPrisma.$transaction).toHaveBeenCalled();
  });

  it("still refuses a folder owned by another org before opening a transaction", async () => {
    mockPrisma.orgResourceFolder.findFirst.mockResolvedValue(null);
    expect(await deleteFolder(ORG, "f-other")).toEqual({ error: "Folder not found" });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });
});

describe("B3 — deleteResource counts attachments under the row lock it deletes with", () => {
  function stubResource() {
    mockPrisma.orgResource.findFirst.mockResolvedValue({
      id: "R",
      storagePath: "org-resources/org-A/R/a.pdf",
    });
  }

  it("BLOCKS when the resource is attached only AFTER the first read", async () => {
    stubResource();
    // Outside the transaction the resource looks unattached; by the time the
    // row lock is held, a lesson has claimed it.
    mockPrisma.lessonOrgResource.count.mockImplementation(() =>
      Promise.resolve(inTx ? 1 : 0),
    );

    const res = await deleteResource(ORG, "R");

    expect(res).toEqual({ blocked: { lessons: 1, steps: 0, total: 1 } });
    expect(mockPrisma.orgResource.delete).not.toHaveBeenCalled();
    expect(mockStorage.deleteStorageObjects).not.toHaveBeenCalled();
  });

  it("takes a FOR UPDATE lock on the row before counting or deleting", async () => {
    stubResource();
    mockPrisma.orgResource.delete.mockResolvedValue({ id: "R" });

    await deleteResource(ORG, "R");

    const locks = rawSql().filter((s) => /FOR UPDATE/i.test(s));
    expect(locks.some((s) => /"OrgResource"/.test(s))).toBe(true);
    expect(mockPrisma.$transaction).toHaveBeenCalled();
  });

  it("deletes the bytes only AFTER the transaction commits", async () => {
    stubResource();
    mockPrisma.orgResource.delete.mockResolvedValue({ id: "R" });
    const order: string[] = [];
    mockPrisma.$transaction.mockImplementation(
      async (fn: (tx: typeof mockPrisma) => Promise<unknown>) => {
        const out = await fn(mockPrisma);
        order.push("commit");
        return out;
      },
    );
    mockStorage.deleteStorageObjects.mockImplementation(() => {
      order.push("s3");
      return Promise.resolve({ deleted: 1, errors: [] });
    });

    await deleteResource(ORG, "R");
    expect(order).toEqual(["commit", "s3"]);
  });

  it("returns not-found for another org's resource without opening a transaction", async () => {
    mockPrisma.orgResource.findFirst.mockResolvedValue(null);
    expect(await deleteResource(ORG, "R")).toEqual({ error: "Resource not found" });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });
});

describe("B4 — a replayed upload confirmation is idempotent, never a second row", () => {
  const PATH = `org-resources/${ORG}/abc/deck.pdf`;

  function stubGoodUpload() {
    mockStorage.headObject.mockResolvedValue({
      contentLength: 1234,
      contentType: "application/pdf",
    });
  }

  /** What Prisma raises when the new unique index on storagePath is violated. */
  function uniqueViolation() {
    return Object.assign(new Error("Unique constraint failed"), {
      code: "P2002",
      meta: { target: ["storagePath"] },
    });
  }

  it("returns the FIRST row and keeps the bytes when the confirm is replayed", async () => {
    stubGoodUpload();
    mockPrisma.orgResource.create.mockRejectedValue(uniqueViolation());
    const firstRow = {
      id: "R1",
      brandId: ORG,
      folderId: null,
      kind: "PDF",
      title: "Deck",
      url: null,
      storagePath: PATH,
      mimeType: "application/pdf",
      sizeBytes: BigInt(1234),
      filename: "deck.pdf",
      sortOrder: 0,
      createdById: "u1",
      createdAt: new Date(0),
      updatedAt: new Date(0),
    };
    mockPrisma.orgResource.findFirst.mockResolvedValue(firstRow);

    const res = await createFileResourceFromUpload({
      orgId: ORG,
      userId: "u1",
      folderId: null,
      title: "Deck",
      storagePath: PATH,
    });

    expect(res).toMatchObject({ resource: { id: "R1", storagePath: PATH } });
    // THE critical assertion: the retry must not destroy the object the
    // already-committed first row points at.
    expect(mockStorage.deleteStorageObjects).not.toHaveBeenCalled();
    // …and the lookup stays tenant-scoped.
    expect(mockPrisma.orgResource.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { brandId: ORG, storagePath: PATH } }),
    );
  });

  it("still removes the bytes when the insert fails for any OTHER reason", async () => {
    stubGoodUpload();
    mockPrisma.orgResource.create.mockRejectedValue(new Error("connection reset"));

    await expect(
      createFileResourceFromUpload({
        orgId: ORG,
        userId: "u1",
        folderId: null,
        title: "Deck",
        storagePath: PATH,
      }),
    ).rejects.toThrow(/connection reset/);
    expect(mockStorage.deleteStorageObjects).toHaveBeenCalledWith([PATH]);
  });

  it("rethrows if the unique violation somehow has no surviving row", async () => {
    stubGoodUpload();
    mockPrisma.orgResource.create.mockRejectedValue(uniqueViolation());
    mockPrisma.orgResource.findFirst.mockResolvedValue(null);

    await expect(
      createFileResourceFromUpload({
        orgId: ORG,
        userId: "u1",
        folderId: null,
        title: "Deck",
        storagePath: PATH,
      }),
    ).rejects.toMatchObject({ code: "P2002" });
    // Ambiguous state — never guess and destroy bytes.
    expect(mockStorage.deleteStorageObjects).not.toHaveBeenCalled();
  });
});
