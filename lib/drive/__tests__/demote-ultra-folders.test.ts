/**
 * Unit tests for demoteUltraDriveFolders — the fail-closed drive-folder
 * backfill run when a user leaves ULTRA.
 *
 * The fixture is a where-HONORING in-memory transaction fake: findMany applies
 * the exact where-clause the helper passes (userId + both-null), so a guard
 * that wrongly matched a populated or foreign row would be caught here at
 * runtime — not a dumb spy that returns whatever it's told. `isActive` is
 * deliberately NOT part of the where (see demote-ultra-folders.ts's docblock:
 * inactive rows are backfilled too, since reactivation via PATCH never
 * re-remediates), so fixtures set `isActive` freely without it constraining
 * matches.
 *
 * It also satisfies the helper's DriveFolderBackfillTx contract structurally,
 * with NO `as unknown as` cast (rail).
 */
import { describe, it, expect } from "vitest";
import {
  demoteUltraDriveFolders,
  type DriveFolderBackfillTx,
} from "@/lib/drive/demote-ultra-folders";
import { resolveDriveImportFolderId } from "@/lib/drive/va-working-hours";

interface FakeFolderRow {
  id: string;
  userId: string;
  isActive: boolean;
  folderId: string;
  rawFolderId: string | null;
  readyFolderId: string | null;
}

/**
 * Build a transaction fake backed by a mutable row store. findMany honors the
 * where-clause exactly (equality on every provided field), so the helper's
 * safety guards are actually exercised.
 */
function makeFakeTx(seed: readonly FakeFolderRow[]): {
  tx: DriveFolderBackfillTx;
  rows: FakeFolderRow[];
} {
  const rows: FakeFolderRow[] = seed.map((r) => ({ ...r }));
  const tx: DriveFolderBackfillTx = {
    driveWatchFolder: {
      async findMany(args) {
        // Honor the where by KEY PRESENCE (not fixed destructuring): a guard the
        // helper drops (e.g. rawFolderId/readyFolderId) stops constraining the
        // match, so a clobber mutation that widens the where surfaces here.
        const w: Partial<FakeFolderRow> = args.where;
        return rows
          .filter(
            (r) =>
              (!("userId" in w) || r.userId === w.userId) &&
              (!("isActive" in w) || r.isActive === w.isActive) &&
              (!("rawFolderId" in w) || r.rawFolderId === w.rawFolderId) &&
              (!("readyFolderId" in w) || r.readyFolderId === w.readyFolderId),
          )
          .map((r) => ({ id: r.id, folderId: r.folderId }));
      },
      async update(args) {
        const idx = rows.findIndex((r) => r.id === args.where.id);
        if (idx === -1) throw new Error(`fake: no row ${args.where.id}`);
        rows[idx] = { ...rows[idx], rawFolderId: args.data.rawFolderId };
        return rows[idx];
      },
    },
  };
  return { tx, rows };
}

const bothNullActive = (
  over: Partial<FakeFolderRow> = {},
): FakeFolderRow => ({
  id: "f1",
  userId: "u-1",
  isActive: true,
  folderId: "raw-inbox",
  rawFolderId: null,
  readyFolderId: null,
  ...over,
});

describe("demoteUltraDriveFolders — backfills legacy both-null folders", () => {
  it("copies folderId into rawFolderId for an active both-null row", async () => {
    const { tx, rows } = makeFakeTx([bothNullActive()]);
    const n = await demoteUltraDriveFolders(tx, "u-1");
    expect(n).toBe(1);
    expect(rows[0].rawFolderId).toBe("raw-inbox");
    // The backfilled row now fail-closes: non-ULTRA resolve → null (skip).
    expect(
      resolveDriveImportFolderId(
        {
          folderId: rows[0].folderId,
          rawFolderId: rows[0].rawFolderId,
          readyFolderId: rows[0].readyFolderId,
        },
        false,
      ),
    ).toBeNull();
  });

  it("backfills EVERY matching folder the user owns", async () => {
    const { tx, rows } = makeFakeTx([
      bothNullActive({ id: "f1", folderId: "raw-a" }),
      bothNullActive({ id: "f2", folderId: "raw-b" }),
    ]);
    const n = await demoteUltraDriveFolders(tx, "u-1");
    expect(n).toBe(2);
    expect(rows.find((r) => r.id === "f1")?.rawFolderId).toBe("raw-a");
    expect(rows.find((r) => r.id === "f2")?.rawFolderId).toBe("raw-b");
  });
});

describe("demoteUltraDriveFolders — never touches rows it must not", () => {
  it("does NOT clobber a folder that already has rawFolderId + readyFolderId (keeps importing READY)", async () => {
    const populated: FakeFolderRow = {
      id: "f-ready",
      userId: "u-1",
      isActive: true,
      folderId: "main",
      rawFolderId: "raw",
      readyFolderId: "ready",
    };
    const { tx, rows } = makeFakeTx([
      populated,
      bothNullActive({ id: "f-legacy", folderId: "legacy" }),
    ]);
    const n = await demoteUltraDriveFolders(tx, "u-1");
    // Only the legacy both-null row is touched.
    expect(n).toBe(1);
    const after = rows.find((r) => r.id === "f-ready");
    expect(after?.rawFolderId).toBe("raw"); // NOT clobbered
    expect(after?.readyFolderId).toBe("ready");
    // The populated row still imports from READY.
    expect(
      resolveDriveImportFolderId(
        { folderId: "main", rawFolderId: "raw", readyFolderId: "ready" },
        false,
      ),
    ).toBe("ready");
    // The legacy row was backfilled.
    expect(rows.find((r) => r.id === "f-legacy")?.rawFolderId).toBe("legacy");
  });

  it("DOES backfill an inactive REAL folder (reactivation is a one-PATCH self-serve action with no re-remediation)", async () => {
    // Regression for the #751-class hole: PATCH /api/campaigns/[id]/drive-watch
    // accepts `{ isActive: true }` alone with no folder re-verification, so an
    // inactive legacy both-null row pointing at a real raw-footage folder must
    // be backfilled NOW — leaving it untouched would let a downgraded creator
    // reactivate straight into the unremediated `?? folderId` fallback.
    const { tx, rows } = makeFakeTx([
      bothNullActive({ id: "f-inactive", isActive: false, folderId: "raw-inbox" }),
    ]);
    const n = await demoteUltraDriveFolders(tx, "u-1");
    expect(n).toBe(1);
    expect(rows[0].rawFolderId).toBe("raw-inbox");
    // Simulate the reactivation PATCH (isActive flips true, rawFolderId
    // untouched — the route only sets fields explicitly provided) and confirm
    // the resolver now fail-closes instead of falling through to raw footage.
    expect(
      resolveDriveImportFolderId(
        {
          folderId: rows[0].folderId,
          rawFolderId: rows[0].rawFolderId,
          readyFolderId: rows[0].readyFolderId,
        },
        false,
      ),
    ).toBeNull();
  });

  it("skips a stub with folderId '' (not importable; would only pause a future setup)", async () => {
    const { tx, rows } = makeFakeTx([
      bothNullActive({ id: "f-empty", folderId: "" }),
    ]);
    const n = await demoteUltraDriveFolders(tx, "u-1");
    expect(n).toBe(0);
    expect(rows[0].rawFolderId).toBeNull();
  });

  it("skips an INACTIVE stub with folderId '' too (the '' check, not isActive, is what protects stubs)", async () => {
    const { tx, rows } = makeFakeTx([
      bothNullActive({ id: "f-empty-inactive", isActive: false, folderId: "" }),
    ]);
    const n = await demoteUltraDriveFolders(tx, "u-1");
    expect(n).toBe(0);
    expect(rows[0].rawFolderId).toBeNull();
  });

  it("does NOT clobber an INACTIVE folder that already has rawFolderId + readyFolderId set", async () => {
    const populatedInactive: FakeFolderRow = {
      id: "f-ready-inactive",
      userId: "u-1",
      isActive: false,
      folderId: "main",
      rawFolderId: "raw",
      readyFolderId: "ready",
    };
    const { tx, rows } = makeFakeTx([populatedInactive]);
    const n = await demoteUltraDriveFolders(tx, "u-1");
    expect(n).toBe(0);
    const after = rows.find((r) => r.id === "f-ready-inactive");
    expect(after?.rawFolderId).toBe("raw"); // NOT clobbered
    expect(after?.readyFolderId).toBe("ready");
  });

  it("only touches the downgraded user's rows, never another user's", async () => {
    const { tx, rows } = makeFakeTx([
      bothNullActive({ id: "mine", userId: "u-1", folderId: "raw-mine" }),
      bothNullActive({ id: "theirs", userId: "u-2", folderId: "raw-theirs" }),
    ]);
    const n = await demoteUltraDriveFolders(tx, "u-1");
    expect(n).toBe(1);
    expect(rows.find((r) => r.id === "mine")?.rawFolderId).toBe("raw-mine");
    expect(rows.find((r) => r.id === "theirs")?.rawFolderId).toBeNull();
  });
});

describe("demoteUltraDriveFolders — idempotent + safe on empty", () => {
  it("a second downgrade is a no-op (rawFolderId already set → matches nothing)", async () => {
    const { tx, rows } = makeFakeTx([bothNullActive({ folderId: "raw-x" })]);
    const first = await demoteUltraDriveFolders(tx, "u-1");
    expect(first).toBe(1);
    expect(rows[0].rawFolderId).toBe("raw-x");
    const second = await demoteUltraDriveFolders(tx, "u-1");
    expect(second).toBe(0);
    expect(rows[0].rawFolderId).toBe("raw-x"); // unchanged
  });

  it("a user with zero drive-watch folders → 0, no throw", async () => {
    const { tx } = makeFakeTx([]);
    await expect(demoteUltraDriveFolders(tx, "u-1")).resolves.toBe(0);
  });
});
