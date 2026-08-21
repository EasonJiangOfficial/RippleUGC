/**
 * `lib/editor/escalation.ts` — the escalation ledger's single authority.
 *
 * Four things are pinned here, and each of them is a defect that has a name:
 *
 *  1. `status` IS A REAL COLUMN AND ONLY THIS MODULE CHANGES IT. V2 derives
 *     "open" from an unresolved `SystemAlert`, so an alert that auto-resolves
 *     silently closes a human's escalation. Two source guards: no other file
 *     may update/upsert/delete a row, and no producer may CREATE one that is
 *     already RESOLVED or DISMISSED.
 *
 *  2. `brandId = NULL` IS A ROUTE, NOT A MISSING FIELD. It sends the row to
 *     Ripple's admin queue. An org's `WHERE "brandId" = $org` correctly drops
 *     those rows; the ADMIN queue must therefore add NO `brandId` predicate at
 *     all, because `"brandId" <> $org` is UNKNOWN for NULL in SQL and would
 *     empty the queue of exactly the rows it exists for.
 *
 *  3. RAISING IS NOT A POST MUTATION. The create payload carries
 *     `EditorEscalation` columns and nothing else, and the raise path never
 *     calls a `scheduledPost` writer.
 *
 *  4. IT IS NEVER A PUBLISH GATE. `lib/posts/editor-hold.ts` is the single
 *     authority on whether a post is held at an editor, and it must never
 *     learn this table exists.
 */
import { describe, it, expect, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { EditorEscalation } from "@prisma/client";
import {
  ESCALATION_STATUSES,
  adminEscalationWhere,
  escalationCountsByStatus,
  escalationCreateData,
  escalationStatusUpdateData,
  isClosedEscalationStatus,
  isDuplicateEscalation,
  isEscalationReason,
  isEscalationStatus,
  orgEscalationWhere,
  raiseEscalation,
  setEscalationStatusAsAdmin,
  setEscalationStatusForOrg,
  type EscalationWriteClient,
} from "@/lib/editor/escalation";

const REPO_ROOT = process.cwd();

const RAISE = {
  scheduledPostId: "post-1",
  brandId: "brand-1",
  reason: "CLAIM_TIMEOUT",
  raisedByUserId: null,
} as const;

function row(over: Partial<EditorEscalation> = {}): EditorEscalation {
  return {
    id: "esc-1",
    scheduledPostId: "post-1",
    brandId: "brand-1",
    reason: "CLAIM_TIMEOUT",
    status: "OPEN",
    revisionNumber: null,
    raisedByUserId: null,
    note: null,
    dedupeKey: null,
    resolvedAt: null,
    resolvedByUserId: null,
    resolutionNote: null,
    createdAt: new Date("2026-08-20T00:00:00Z"),
    updatedAt: new Date("2026-08-20T00:00:00Z"),
    ...over,
  } as EditorEscalation;
}

/**
 * A fake Prisma with a `scheduledPost` delegate wired in DELIBERATELY: the
 * point of several tests below is that the raise path never reaches for it.
 */
type MockFn = ReturnType<typeof vi.fn>;

type FakeDb = EscalationWriteClient & {
  editorEscalation: { create: MockFn; updateMany: MockFn; findUnique: MockFn };
  scheduledPost: { update: MockFn; updateMany: MockFn };
};

function fakeDb(
  over: { create?: MockFn; updateMany?: MockFn; findUnique?: MockFn } = {},
): FakeDb {
  return {
    editorEscalation: {
      create: over.create ?? vi.fn().mockResolvedValue(row()),
      updateMany: over.updateMany ?? vi.fn().mockResolvedValue({ count: 1 }),
      findUnique: over.findUnique ?? vi.fn().mockResolvedValue(row()),
    },
    scheduledPost: {
      update: vi.fn(),
      updateMany: vi.fn(),
    },
  } as unknown as FakeDb;
}

// ── 1. The allowlists ───────────────────────────────────────────────────────

describe("the reason and status allowlists", () => {
  it.each(["CLAIM_TIMEOUT", "DELIVERY_TIMEOUT", "EDITOR_BLOCKED", "CREATOR_REPORTED"])(
    "accepts the reason %s",
    (reason) => expect(isEscalationReason(reason)).toBe(true),
  );

  it("rejects anything off the allowlist as a reason", () => {
    for (const bad of ["", "claim_timeout", "TIMEOUT", null, undefined, 1]) {
      expect(isEscalationReason(bad)).toBe(false);
    }
  });

  it("accepts exactly the four DebugRequestStatus values", () => {
    expect([...ESCALATION_STATUSES]).toEqual([
      "OPEN",
      "IN_PROGRESS",
      "RESOLVED",
      "DISMISSED",
    ]);
    for (const s of ESCALATION_STATUSES) expect(isEscalationStatus(s)).toBe(true);
    expect(isEscalationStatus("CLOSED")).toBe(false);
    expect(isEscalationStatus(null)).toBe(false);
  });

  it("knows which two statuses END the row's life", () => {
    expect(isClosedEscalationStatus("RESOLVED")).toBe(true);
    expect(isClosedEscalationStatus("DISMISSED")).toBe(true);
    expect(isClosedEscalationStatus("OPEN")).toBe(false);
    expect(isClosedEscalationStatus("IN_PROGRESS")).toBe(false);
  });
});

// ── 2. Raising writes escalation columns, and nothing else ──────────────────

describe("escalationCreateData writes EditorEscalation columns only", () => {
  it("emits exactly the seven writable columns", () => {
    expect(Object.keys(escalationCreateData(RAISE)).sort()).toEqual([
      "brandId",
      "dedupeKey",
      "note",
      "raisedByUserId",
      "reason",
      "revisionNumber",
      "scheduledPostId",
    ]);
  });

  it.each(["creativePhase", "status", "videoId", "editedVideoId", "editorState"])(
    "never carries the post column %s",
    (column) => {
      expect(
        Object.keys(
          escalationCreateData({ ...RAISE, note: "stuck", dedupeKey: "k" }),
        ),
      ).not.toContain(column);
    },
  );

  it("omits status so the DB default OPEN is the only place a new row's status is set", () => {
    // A caller that could pass `status` could mint a pre-RESOLVED escalation,
    // i.e. close one from outside this module's two close functions.
    expect(escalationCreateData(RAISE)).not.toHaveProperty("status");
  });

  it("keeps brandId null verbatim — it ROUTES the row, it is not a gap", () => {
    expect(escalationCreateData({ ...RAISE, brandId: null }).brandId).toBeNull();
  });

  it("normalises the note: trimmed, empty becomes null, capped", () => {
    expect(escalationCreateData({ ...RAISE, note: "  help  " }).note).toBe("help");
    expect(escalationCreateData({ ...RAISE, note: "   " }).note).toBeNull();
    expect(escalationCreateData(RAISE).note).toBeNull();
    expect(
      String(escalationCreateData({ ...RAISE, note: "x".repeat(5000) }).note)
        .length,
    ).toBe(2000);
  });
});

describe("raiseEscalation", () => {
  it("writes the escalation and NOTHING on the post", async () => {
    const db = fakeDb();
    await raiseEscalation(db, RAISE);

    expect(db.editorEscalation.create).toHaveBeenCalledTimes(1);
    // The whole requirement, asserted directly: no phase move, no status
    // move, no video pointer change.
    expect(db.scheduledPost.update).not.toHaveBeenCalled();
    expect(db.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("is idempotent on a dedupeKey collision and returns the EXISTING row untouched", async () => {
    const resolved = row({
      id: "esc-9",
      status: "RESOLVED",
      resolvedByUserId: "admin-1",
      dedupeKey: "claim-timeout:post-1:2",
    });
    const db = fakeDb({
      create: vi.fn().mockRejectedValue(
        Object.assign(new Error("Unique constraint failed"), {
          code: "P2002",
          meta: { target: ["dedupeKey"] },
        }),
      ),
      findUnique: vi.fn().mockResolvedValue(resolved),
    });

    const out = await raiseEscalation(db, {
      ...RAISE,
      dedupeKey: "claim-timeout:post-1:2",
    });

    // The sweep re-runs forever. A re-raise must NOT reopen what an admin
    // already resolved, and must not upsert over their resolution note.
    expect(out.status).toBe("RESOLVED");
    expect(db.editorEscalation.updateMany).not.toHaveBeenCalled();
  });

  it("rethrows a P2002 from a different unique index", async () => {
    const db = fakeDb({
      create: vi.fn().mockRejectedValue(
        Object.assign(new Error("Unique constraint failed"), {
          code: "P2002",
          meta: { target: ["campaignId", "scheduledAt"] },
        }),
      ),
    });
    await expect(
      raiseEscalation(db, { ...RAISE, dedupeKey: "k" }),
    ).rejects.toThrow();
    expect(db.editorEscalation.findUnique).not.toHaveBeenCalled();
  });

  it("rethrows a dedupe P2002 when the row it collided with cannot be read back", async () => {
    const db = fakeDb({
      create: vi.fn().mockRejectedValue(
        Object.assign(new Error("dup"), {
          code: "P2002",
          meta: { target: "EditorEscalation_dedupeKey_key" },
        }),
      ),
      findUnique: vi.fn().mockResolvedValue(null),
    });
    await expect(
      raiseEscalation(db, { ...RAISE, dedupeKey: "k" }),
    ).rejects.toThrow();
  });

  it("never swallows a collision when there is no dedupeKey to reconcile against", async () => {
    const db = fakeDb({
      create: vi.fn().mockRejectedValue(
        Object.assign(new Error("dup"), {
          code: "P2002",
          meta: { target: ["dedupeKey"] },
        }),
      ),
    });
    await expect(raiseEscalation(db, RAISE)).rejects.toThrow();
    expect(db.editorEscalation.findUnique).not.toHaveBeenCalled();
  });
});

describe("isDuplicateEscalation", () => {
  it.each([
    ["the column list", ["dedupeKey"]],
    ["the constraint name", "EditorEscalation_dedupeKey_key"],
  ])("recognises a P2002 naming %s", (_label, target) => {
    expect(
      isDuplicateEscalation(
        Object.assign(new Error("dup"), { code: "P2002", meta: { target } }),
      ),
    ).toBe(true);
  });

  it.each([
    ["another index", Object.assign(new Error("dup"), { code: "P2002", meta: { target: ["userId"] } })],
    ["another code", Object.assign(new Error("nope"), { code: "P2025" })],
    ["a plain error", new Error("DB down")],
    ["null", null],
  ])("is false for %s", (_label, err) => {
    expect(isDuplicateEscalation(err)).toBe(false);
  });
});

// ── 3. Closing, and re-opening ──────────────────────────────────────────────

describe("escalationStatusUpdateData", () => {
  const now = new Date("2026-08-21T10:00:00Z");

  it.each(["RESOLVED", "DISMISSED"] as const)(
    "%s stamps who and when",
    (status) => {
      expect(
        escalationStatusUpdateData(
          { status, actorUserId: "admin-1", resolutionNote: "  called them  " },
          now,
        ),
      ).toEqual({
        status,
        resolvedAt: now,
        resolvedByUserId: "admin-1",
        resolutionNote: "called them",
      });
    },
  );

  it.each(["OPEN", "IN_PROGRESS"] as const)(
    "%s CLEARS the whole resolution",
    (status) => {
      // A stale resolvedAt on a reopened row is how "when was this fixed"
      // reporting starts lying.
      expect(
        escalationStatusUpdateData(
          { status, actorUserId: "owner-1", resolutionNote: "ignored" },
          now,
        ),
      ).toEqual({
        status,
        resolvedAt: null,
        resolvedByUserId: null,
        resolutionNote: null,
      });
    },
  );

  it("caps the resolution note", () => {
    expect(
      String(
        escalationStatusUpdateData({
          status: "RESOLVED",
          actorUserId: "a",
          resolutionNote: "y".repeat(9000),
        }).resolutionNote,
      ).length,
    ).toBe(2000);
  });
});

describe("setEscalationStatusForOrg — the org lane is fenced in the WHERE", () => {
  it("carries BOTH the id and the org id, so another org's id is a no-op", async () => {
    const db = fakeDb({ updateMany: vi.fn().mockResolvedValue({ count: 0 }) });
    const out = await setEscalationStatusForOrg(db, "brand-1", "esc-1", {
      status: "RESOLVED",
      actorUserId: "owner-1",
    });

    expect(db.editorEscalation.updateMany.mock.calls[0][0].where).toEqual({
      id: "esc-1",
      brandId: "brand-1",
    });
    expect(out).toBeNull();
    // No matching row means no read-back either.
    expect(db.editorEscalation.findUnique).not.toHaveBeenCalled();
  });

  it("can never reach a platform row: `brandId = $org` excludes NULL", async () => {
    const db = fakeDb();
    await setEscalationStatusForOrg(db, "brand-1", "esc-1", {
      status: "DISMISSED",
      actorUserId: "owner-1",
    });
    const where = db.editorEscalation.updateMany.mock.calls[0][0].where;
    // The fence is an equality on a nullable column. In SQL that is UNKNOWN
    // for NULL, so Ripple's own queue is unreachable from an org inbox — the
    // three-valued logic working FOR us on this side.
    expect(typeof where.brandId).toBe("string");
    expect(where.brandId).not.toBeNull();
  });

  it("reads the row back once the write landed", async () => {
    const db = fakeDb();
    const out = await setEscalationStatusForOrg(db, "brand-1", "esc-1", {
      status: "RESOLVED",
      actorUserId: "owner-1",
    });
    expect(db.editorEscalation.findUnique).toHaveBeenCalledWith({
      where: { id: "esc-1" },
    });
    expect(out).not.toBeNull();
  });

  it("touches no post", async () => {
    const db = fakeDb();
    await setEscalationStatusForOrg(db, "brand-1", "esc-1", {
      status: "RESOLVED",
      actorUserId: "owner-1",
    });
    expect(db.scheduledPost.update).not.toHaveBeenCalled();
    expect(db.scheduledPost.updateMany).not.toHaveBeenCalled();
  });
});

describe("setEscalationStatusAsAdmin — no brandId predicate at all", () => {
  it("fences on the id only, so the NULL-brand rows are reachable", async () => {
    const db = fakeDb();
    await setEscalationStatusAsAdmin(db, "esc-1", {
      status: "RESOLVED",
      actorUserId: "admin-1",
    });
    const where = db.editorEscalation.updateMany.mock.calls[0][0].where;
    expect(where).toEqual({ id: "esc-1" });
    // ANY brandId key here — even `{ not: … }` — would lock Ripple out of the
    // platform queue, since every comparison with NULL is UNKNOWN.
    expect("brandId" in where).toBe(false);
  });

  it("returns null when the id does not exist", async () => {
    const db = fakeDb({ updateMany: vi.fn().mockResolvedValue({ count: 0 }) });
    expect(
      await setEscalationStatusAsAdmin(db, "nope", {
        status: "RESOLVED",
        actorUserId: "admin-1",
      }),
    ).toBeNull();
  });
});

// ── 4. THE THREE-VALUED-LOGIC TRAP, on the read side ────────────────────────

describe("brandId NULL routes to admin — the queries have to agree", () => {
  it("an org inbox asks for equality, which excludes the platform rows", () => {
    expect(orgEscalationWhere("brand-1")).toEqual({ brandId: "brand-1" });
    expect(orgEscalationWhere("brand-1", "OPEN")).toEqual({
      brandId: "brand-1",
      status: "OPEN",
    });
  });

  it("the admin queue emits NO brandId predicate whatsoever", () => {
    const where = adminEscalationWhere("ALL");
    expect(where).toEqual({});
    expect("brandId" in where).toBe(false);
    expect(adminEscalationWhere("ALL", "OPEN")).toEqual({ status: "OPEN" });
  });

  it("the platform scope asks for NULL explicitly, never `not`", () => {
    expect(adminEscalationWhere("PLATFORM")).toEqual({ brandId: null });
    expect(adminEscalationWhere("PLATFORM", "IN_PROGRESS")).toEqual({
      brandId: null,
      status: "IN_PROGRESS",
    });
  });

  it("the admin scope is a SUPERSET of every org inbox plus the platform rows", () => {
    // Stated as a property so a future `{ brandId: { not: … } }` "cleanup",
    // which drops NULLs in SQL, cannot pass this file.
    const all = adminEscalationWhere("ALL");
    expect(Object.keys(all)).toEqual([]);
    expect(Object.keys(orgEscalationWhere("brand-1"))).toEqual(["brandId"]);
  });
});

describe("escalationCountsByStatus", () => {
  it("zero-fills all four statuses", () => {
    expect(escalationCountsByStatus([])).toEqual({
      OPEN: 0,
      IN_PROGRESS: 0,
      RESOLVED: 0,
      DISMISSED: 0,
    });
  });

  it("maps what Postgres returned and ignores anything off the allowlist", () => {
    expect(
      escalationCountsByStatus([
        { status: "OPEN", _count: { _all: 3 } },
        { status: "WAT", _count: { _all: 99 } },
      ]),
    ).toEqual({ OPEN: 3, IN_PROGRESS: 0, RESOLVED: 0, DISMISSED: 0 });
  });
});

// ── 5. Source guards ────────────────────────────────────────────────────────

const SCAN_DIRS = ["app", "lib", "components", "worker"];

function collect(dir: string): string[] {
  const out: string[] = [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "__tests__") continue;
      out.push(...collect(abs));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(relative(REPO_ROOT, abs).split(sep).join("/"));
    }
  }
  return out;
}

const sourceFiles = SCAN_DIRS.flatMap((d) => collect(join(REPO_ROOT, d)));

const ESCALATION_MODULE = "lib/editor/escalation.ts";
const ESCALATION_SURFACES = [
  ESCALATION_MODULE,
  "app/api/org/escalations/route.ts",
  "app/api/org/escalations/[id]/route.ts",
  "app/api/admin/edit-escalations/route.ts",
  "app/api/admin/edit-escalations/[id]/route.ts",
  "components/editor/EscalationInbox.tsx",
];

/** Source with `//` and block comments removed, so prose cannot trip a guard. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

/**
 * The CLOSE surface. `create` is deliberately absent: a producer may raise a
 * row from wherever it lives (worker/edit-deadline-sweep.ts creates one inside
 * the same transaction that stamps its own marker, and forcing that through a
 * helper would break the transaction, not improve it). Changing an existing
 * row's `status` is the thing that must have one owner.
 */
const ESCALATION_MUTATE =
  /editorEscalation\s*\.\s*(update|updateMany|upsert|delete|deleteMany)\b/;

const ESCALATION_CREATE = /editorEscalation\s*\.\s*create(Many)?\b/;

describe("nothing outside lib/editor/escalation.ts can close an escalation", () => {
  it("scans a realistic number of source files (guards against a broken walk)", () => {
    expect(sourceFiles.length).toBeGreaterThan(200);
  });

  it("no other file updates, upserts or deletes an editorEscalation", () => {
    // Deliberately CRUDE about the verbs: no "harmless field" allowlist for
    // somebody to add `status` to later. If this goes red, route the write
    // through setEscalationStatusForOrg / setEscalationStatusAsAdmin.
    const offenders = sourceFiles.filter(
      (f) =>
        f !== ESCALATION_MODULE &&
        ESCALATION_MUTATE.test(readFileSync(join(REPO_ROOT, f), "utf8")),
    );
    expect(offenders).toEqual([]);
  });

  it("the allowed writer really does mutate it (the guard is not vacuous)", () => {
    expect(
      ESCALATION_MUTATE.test(readFileSync(join(REPO_ROOT, ESCALATION_MODULE), "utf8")),
    ).toBe(true);
  });

  it("no producer mints a row that is ALREADY closed", () => {
    // The other half of the same rule. A `create` carrying status RESOLVED or
    // DISMISSED closes an escalation nobody ever looked at, from outside the
    // two functions that are supposed to be the only way to close one.
    const creators = sourceFiles.filter(
      (f) =>
        f !== ESCALATION_MODULE &&
        ESCALATION_CREATE.test(readFileSync(join(REPO_ROOT, f), "utf8")),
    );
    // The sweep exists on main; if every producer disappears, say so loudly
    // rather than passing vacuously.
    expect(creators.length).toBeGreaterThan(0);
    const offenders = creators.filter((f) =>
      /status\s*:\s*"(RESOLVED|DISMISSED)"/.test(
        stripComments(readFileSync(join(REPO_ROOT, f), "utf8")),
      ),
    );
    expect(offenders).toEqual([]);
  });
});

describe("the escalation surfaces never mutate a post", () => {
  it.each(ESCALATION_SURFACES)("%s writes no scheduledPost", (file) => {
    const src = readFileSync(join(REPO_ROOT, file), "utf8");
    expect(
      /scheduledPost\s*\.\s*(create|createMany|update|updateMany|upsert|delete|deleteMany)\b/.test(
        src,
      ),
    ).toBe(false);
  });

  it.each(ESCALATION_SURFACES.filter((f) => f !== ESCALATION_MODULE))(
    "%s spells no brandId filter of its own",
    (file) => {
      // Every brandId predicate on this table has to come from the two where
      // builders in the module, so the `<> $org` shape that silently drops
      // NULLs has exactly one place it could ever be written, and it is
      // guarded. Comments are stripped first: these files EXPLAIN the trap in
      // prose, and a guard that trips on its own documentation is a guard
      // everyone learns to ignore.
      expect(stripComments(readFileSync(join(REPO_ROOT, file), "utf8"))).not.toMatch(
        /brandId\s*:\s*\{/,
      );
    },
  );
});

describe("an escalation is never a publish gate", () => {
  it("lib/posts/editor-hold.ts does not know this table exists", () => {
    // editor-hold.ts is the SINGLE authority on whether a post is held at an
    // editor. Teaching it about escalations would turn a message-to-a-human
    // into a lock on a row, which is the one thing this feature must not do.
    const holdSrc = readFileSync(
      join(REPO_ROOT, "lib/posts/editor-hold.ts"),
      "utf8",
    ).toLowerCase();
    expect(holdSrc).not.toContain("escalat");
  });

  it("nothing under lib/posts reaches for the escalation module", () => {
    // lib/posts is where a publish decision is made. Scoped there rather than
    // to every file that merely renders a hold banner, so this guard stays a
    // statement about the publish path and not a tripwire on unrelated UI.
    const leaked = sourceFiles.filter(
      (f) =>
        f.startsWith("lib/posts/") &&
        readFileSync(join(REPO_ROOT, f), "utf8").includes("@/lib/editor/escalation"),
    );
    expect(leaked).toEqual([]);
  });

  it("the escalation module cannot reach the publish path either", () => {
    // It imports the Prisma types and nothing else, so there is no route by
    // which a publish decision could start consulting this table.
    const imports = [
      ...readFileSync(join(REPO_ROOT, ESCALATION_MODULE), "utf8").matchAll(
        /^\s*import\s+(?:type\s+)?.*?from\s+"([^"]+)"/gm,
      ),
    ].map((m) => m[1]);
    expect([...new Set(imports)]).toEqual(["@prisma/client"]);
  });
});
