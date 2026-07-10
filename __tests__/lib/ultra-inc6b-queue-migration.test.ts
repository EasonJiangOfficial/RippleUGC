/**
 * Ultra Inc 6b — EDITOR POOL: migration additive-safety + the /editor/queue
 * read model (IDOR-scoping, revision-note surfacing, money-freeness).
 *
 * Two concerns, one file (the reviewer's "migration-queue-read" area):
 *
 *   A. The EditTask migration is ADDITIVE-ONLY (CREATE TABLE + INDEX + FK + RLS,
 *      never DROP / ALTER COLUMN / RENAME on an existing table) and RLS-locked,
 *      and the raw SQL stays consistent with prisma/schema.prisma.
 *
 *   B. getEditorPoolQueue() returns the org AVAILABLE pool + ONLY the acting
 *      editor's own CLAIMED tasks — another editor's claimed set inside the SAME
 *      org must never leak (the core IDOR failure mode) — surfaces the persisted
 *      revision note, and is MONEY-FREE by query whitelist.
 *
 *   C. GET /api/editor/queue fails closed (401/403) and passes the session's
 *      (userId, brandId) straight through — a caller cannot widen the scope.
 *
 * Every assertion checks EXACT rows / where-clauses / statuses — never merely
 * "did not throw". A should-pass test that fails on the real code is a REAL BUG.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "fs";
import path from "path";

// ───────────────────────── A. MIGRATION SQL (static) ───────────────────────

const MIGRATION_DIR = "20260708130000_ultra_inc6b_edit_task";
const PRIOR_LATEST_DIR = "20260708123000_ultra_inc4_brand_contact_note";

function loadMigration(dir: string): string {
  return readFileSync(
    path.join(process.cwd(), "prisma", "migrations", dir, "migration.sql"),
    "utf8",
  );
}

/** Strip SQL line-comments so keyword scans don't trip on prose. */
function stripComments(sql: string): string {
  return sql
    .split("\n")
    .filter((l) => !l.trim().startsWith("--"))
    .join("\n");
}

describe("Inc6b migration — additive-only + RLS-locked", () => {
  const sql = loadMigration(MIGRATION_DIR);
  const code = stripComments(sql);

  it("creates the brand-new EditTask table", () => {
    expect(code).toMatch(/CREATE TABLE "EditTask"/);
  });

  it("contains NO destructive / column-mutating verbs (ON DELETE FK clauses excluded)", () => {
    // NOTE: "ON DELETE CASCADE"/"ON DELETE SET NULL" legitimately contain the
    // word DELETE — so we match the DESTRUCTIVE forms specifically, never a
    // bare \bDELETE\b which would false-positive on the FK actions.
    expect(code).not.toMatch(/DROP\s+TABLE/i);
    expect(code).not.toMatch(/DROP\s+COLUMN/i);
    expect(code).not.toMatch(/DROP\s+INDEX/i);
    expect(code).not.toMatch(/DROP\s+CONSTRAINT/i);
    expect(code).not.toMatch(/TRUNCATE/i);
    expect(code).not.toMatch(/DELETE\s+FROM/i);
    expect(code).not.toMatch(/ALTER\s+COLUMN/i);
    expect(code).not.toMatch(/RENAME/i);
    // A bare UPDATE data-migration would also be non-additive.
    expect(code).not.toMatch(/^\s*UPDATE\s+"/im);
  });

  it("every ALTER TABLE targets ONLY the new EditTask table (no existing table mutated)", () => {
    const alters = code.match(/ALTER TABLE\s+("public"\.)?"([A-Za-z]+)"/g) ?? [];
    expect(alters.length).toBeGreaterThan(0);
    for (const stmt of alters) {
      expect(stmt).toMatch(/"EditTask"/);
    }
  });

  it("locks the table with RLS + REVOKE ALL from anon/authenticated (v4 pattern)", () => {
    expect(code).toMatch(
      /ALTER TABLE "public"\."EditTask" ENABLE ROW LEVEL SECURITY/,
    );
    expect(code).toMatch(
      /REVOKE ALL ON TABLE "public"\."EditTask" FROM anon, authenticated/,
    );
  });

  it("declares the idempotency key: UNIQUE index on scheduledPostId", () => {
    expect(code).toMatch(
      /CREATE UNIQUE INDEX "EditTask_scheduledPostId_key" ON "EditTask"\("scheduledPostId"\)/,
    );
  });

  it("indexes the pool read (brandId,status) + editor queue (editorUserId,status) + stale sweep (status,claimedAt)", () => {
    expect(code).toMatch(/CREATE INDEX "EditTask_brandId_status_idx" ON "EditTask"\("brandId", "status"\)/);
    expect(code).toMatch(/CREATE INDEX "EditTask_editorUserId_status_idx" ON "EditTask"\("editorUserId", "status"\)/);
    expect(code).toMatch(/CREATE INDEX "EditTask_status_claimedAt_idx" ON "EditTask"\("status", "claimedAt"\)/);
  });

  it("wires the FKs with the exact delete behavior (footage/creator Cascade, editor/campaign SetNull)", () => {
    expect(code).toMatch(
      /"EditTask_scheduledPostId_fkey"[\s\S]*REFERENCES "ScheduledPost"\("id"\) ON DELETE CASCADE/,
    );
    expect(code).toMatch(
      /"EditTask_creatorUserId_fkey"[\s\S]*REFERENCES "User"\("id"\) ON DELETE CASCADE/,
    );
    expect(code).toMatch(
      /"EditTask_editorUserId_fkey"[\s\S]*REFERENCES "User"\("id"\) ON DELETE SET NULL/,
    );
    expect(code).toMatch(
      /"EditTask_campaignId_fkey"[\s\S]*REFERENCES "Campaign"\("id"\) ON DELETE SET NULL/,
    );
  });

  it("keeps editorUserId NULLABLE (null-until-claimed powers the atomic claim) and status NOT NULL DEFAULT AVAILABLE", () => {
    // The create-table block only.
    const createBlock = code.slice(
      code.indexOf('CREATE TABLE "EditTask"'),
      code.indexOf(");", code.indexOf('CREATE TABLE "EditTask"')),
    );
    const editorLine = createBlock
      .split("\n")
      .find((l) => l.includes('"editorUserId"'));
    expect(editorLine).toBeDefined();
    // The atomic Uber-accept guards on editorUserId=null → the column CANNOT be
    // NOT NULL or the very first claim would be impossible.
    expect(editorLine).not.toMatch(/NOT NULL/);
    expect(createBlock).toMatch(/"status" TEXT NOT NULL DEFAULT 'AVAILABLE'/);
    expect(createBlock).toMatch(/"editRevisionCount" INTEGER NOT NULL DEFAULT 0/);
  });

  it("the CREATE TABLE column set is CONSISTENT with prisma/schema.prisma", () => {
    const createBlock = sql.slice(
      sql.indexOf('CREATE TABLE "EditTask"'),
      sql.indexOf(");", sql.indexOf('CREATE TABLE "EditTask"')),
    );
    const expectedColumns = [
      "id",
      "scheduledPostId",
      "creatorUserId",
      "campaignId",
      "brandId",
      "status",
      "editorUserId",
      "claimedAt",
      "submittedAt",
      "revisionNote",
      "editRevisionCount",
      "lastNudgedAt",
      "createdAt",
      "updatedAt",
    ];
    for (const col of expectedColumns) {
      expect(createBlock).toMatch(new RegExp(`"${col}"`));
    }
  });

  it("sorts AFTER the prior-latest migration so prisma applies it last (FK targets already exist)", () => {
    const ts = (dir: string) => dir.split("_")[0];
    expect(Number(ts(MIGRATION_DIR))).toBeGreaterThan(
      Number(ts(PRIOR_LATEST_DIR)),
    );
  });
});

// ───────────────────── B. QUEUE READ MODEL (mocked Prisma) ─────────────────

type StoredTask = {
  id: string;
  scheduledPostId: string;
  status: string;
  brandId: string | null;
  editorUserId: string | null;
  revisionNote: string | null;
  editRevisionCount: number;
  claimedAt: Date | null;
  createdAt: Date;
  /** Orgs the creator holds a BrandMembership in — backs the S1(d) predicate. */
  creatorOrgs: string[];
  creator: { id: string; name: string | null };
  campaign: { id: string; name: string; brand: { name: string | null } | null } | null;
  scheduledPost: {
    script: string | null;
    description: string | null;
    referenceVideoSnapshot: unknown;
  };
};

const store = vi.hoisted(() => ({ tasks: [] as unknown[] }));
const captured = vi.hoisted(
  () => ({ calls: [] as Array<{ where: Record<string, unknown>; select: unknown; take: number; orderBy: unknown }> }),
);

/** Equality-match every scalar key, plus the S1(d) creator-membership relation. */
function matchesWhere(t: StoredTask, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (k === "creator") {
      // Faithful `creator: { creatorMemberships: { some: { brandId } } }` — the
      // task's creator must STILL hold a membership in the acting org.
      const brandId = (
        v as { creatorMemberships: { some: { brandId: string } } }
      ).creatorMemberships.some.brandId;
      return t.creatorOrgs.includes(brandId);
    }
    return (t as unknown as Record<string, unknown>)[k] === v;
  });
}

const mockPrisma = vi.hoisted(() => ({
  editTask: {
    findMany: vi.fn(
      async (args: {
        where: Record<string, unknown>;
        select: unknown;
        take: number;
        orderBy: unknown;
      }) => {
        captured.calls.push({
          where: args.where,
          select: args.select,
          take: args.take,
          orderBy: args.orderBy,
        });
        const rows = (store.tasks as StoredTask[])
          .filter((t) => matchesWhere(t, args.where))
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
          .slice(0, args.take);
        return rows;
      },
    ),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const { getEditorPoolQueue } = await import("@/lib/editor/pool-queue");

function makeTask(over: Partial<StoredTask>): StoredTask {
  return {
    id: "t-x",
    scheduledPostId: "post-x",
    status: "AVAILABLE",
    brandId: "brand-1",
    editorUserId: null,
    revisionNote: null,
    editRevisionCount: 0,
    claimedAt: null,
    createdAt: new Date("2026-07-08T00:00:00.000Z"),
    // Default: the creator is a member of BOTH orgs used in these fixtures, so
    // the S1(d) predicate passes unless a test overrides creatorOrgs.
    creatorOrgs: ["brand-1", "brand-2"],
    creator: { id: "creator-1", name: "Ava" },
    campaign: { id: "camp-1", name: "Summer", brand: { name: "Acme" } },
    scheduledPost: { script: "hook line", description: "caption text", referenceVideoSnapshot: null },
    ...over,
  };
}

const MONEY_KEY = /pay|earn|amount|price|money|rate\b|token|payout|invoice|salary|wage|cost|fee|balance|revenue|commission/i;

function deepKeys(obj: unknown, acc: string[] = []): string[] {
  if (obj && typeof obj === "object") {
    for (const [k, v] of Object.entries(obj)) {
      acc.push(k);
      deepKeys(v, acc);
    }
  }
  return acc;
}

beforeEach(() => {
  store.tasks = [];
  captured.calls = [];
  mockPrisma.editTask.findMany.mockClear();
});

describe("getEditorPoolQueue — IDOR scoping", () => {
  it("returns brand's AVAILABLE pool but ONLY THIS editor's CLAIMED — another editor's claimed in the SAME org never leaks", async () => {
    store.tasks = [
      makeTask({ id: "avail-b1", scheduledPostId: "p-a1", status: "AVAILABLE", brandId: "brand-1", editorUserId: null }),
      makeTask({ id: "avail-b2", scheduledPostId: "p-a2", status: "AVAILABLE", brandId: "brand-2", editorUserId: null }),
      makeTask({ id: "claim-me", scheduledPostId: "p-c1", status: "CLAIMED", brandId: "brand-1", editorUserId: "editor-A", claimedAt: new Date("2026-07-08T01:00:00Z") }),
      makeTask({ id: "claim-other", scheduledPostId: "p-c2", status: "CLAIMED", brandId: "brand-1", editorUserId: "editor-B", claimedAt: new Date("2026-07-08T01:00:00Z") }),
      makeTask({ id: "submitted-me", scheduledPostId: "p-c3", status: "SUBMITTED", brandId: "brand-1", editorUserId: "editor-A" }),
    ];

    const queue = await getEditorPoolQueue("editor-A", "brand-1");

    // AVAILABLE bucket: only brand-1, and NOT the CLAIMED brand-1 rows.
    expect(queue.available.map((r) => r.id)).toEqual(["avail-b1"]);
    // CLAIMED bucket: ONLY editor-A's CLAIMED — never editor-B's (same org leak),
    // never editor-A's already-SUBMITTED row.
    expect(queue.claimed.map((r) => r.id)).toEqual(["claim-me"]);
    expect(queue.claimed.map((r) => r.id)).not.toContain("claim-other");
  });

  it("queries AVAILABLE by {brandId,status} and CLAIMED by {brandId,editorUserId,status} — claimed is org- AND owner-scoped", async () => {
    await getEditorPoolQueue("editor-A", "brand-1");

    expect(captured.calls).toHaveLength(2);
    const availWhere = captured.calls.find(
      (c) => c.where.status === "AVAILABLE",
    )?.where;
    const claimWhere = captured.calls.find(
      (c) => c.where.status === "CLAIMED",
    )?.where;

    // Both buckets ALSO carry the S1(d) live creator-membership predicate so a
    // moved/removed creator's stranded task can never surface in the pool read.
    const creatorInOrg = { creatorMemberships: { some: { brandId: "brand-1" } } };
    expect(availWhere).toEqual({
      brandId: "brand-1",
      status: "AVAILABLE",
      creator: creatorInOrg,
    });
    // The claimed bucket keys on BOTH brandId (org) AND editorUserId (ownership).
    // Owner-only would surface the tasks this editor's id holds in a DIFFERENT
    // org (cross-org leak, FIX 2); org-only would surface OTHER editors' claimed
    // tasks in this org. Both keys are required to be safe.
    expect(claimWhere).toEqual({
      brandId: "brand-1",
      editorUserId: "editor-A",
      status: "CLAIMED",
      creator: creatorInOrg,
    });
    expect(claimWhere).toHaveProperty("brandId", "brand-1");
  });

  it("(S1 d) EXCLUDES a task whose creator has LEFT the acting org — even an AVAILABLE brand-1 row", async () => {
    store.tasks = [
      // brandId still says brand-1 (denormalized, not yet reconciled), but the
      // creator no longer holds a brand-1 membership → must NOT surface.
      makeTask({ id: "stranded", scheduledPostId: "p-s", status: "AVAILABLE", brandId: "brand-1", editorUserId: null, creatorOrgs: ["brand-2"] }),
      // a legitimately in-org creator's task DOES surface.
      makeTask({ id: "legit", scheduledPostId: "p-l", status: "AVAILABLE", brandId: "brand-1", editorUserId: null, creatorOrgs: ["brand-1"] }),
    ];
    const queue = await getEditorPoolQueue("editor-A", "brand-1");
    expect(queue.available.map((r) => r.id)).toEqual(["legit"]);
    expect(queue.available.map((r) => r.id)).not.toContain("stranded");
  });

  it("FIX 2 — a multi-org editor's claimed bucket EXCLUDES the task their own id claimed in ANOTHER org", async () => {
    store.tasks = [
      makeTask({
        id: "mine-b1",
        scheduledPostId: "p-b1",
        status: "CLAIMED",
        brandId: "brand-1",
        editorUserId: "editor-A",
        revisionNote: "brand-1 note",
        claimedAt: new Date("2026-07-08T01:00:00Z"),
      }),
      makeTask({
        id: "mine-b2",
        scheduledPostId: "p-b2",
        status: "CLAIMED",
        brandId: "brand-2",
        editorUserId: "editor-A",
        revisionNote: "brand-2 SECRET note",
        claimedAt: new Date("2026-07-08T01:00:00Z"),
      }),
    ];

    // Acting under brand-1 — the brand-2 task this same id claimed must NOT leak.
    const queue = await getEditorPoolQueue("editor-A", "brand-1");

    expect(queue.claimed.map((r) => r.id)).toEqual(["mine-b1"]);
    expect(queue.claimed.map((r) => r.id)).not.toContain("mine-b2");
    // The cross-org creator/script/caption/revision-note never crosses over.
    expect(queue.claimed.map((r) => r.revisionNote)).not.toContain(
      "brand-2 SECRET note",
    );
  });

  it("short-circuits to empty buckets with NO DB query when brandId is empty (fail-closed)", async () => {
    store.tasks = [makeTask({ id: "x", status: "AVAILABLE", brandId: "brand-1" })];
    const queue = await getEditorPoolQueue("editor-A", "");
    expect(queue).toEqual({ available: [], claimed: [] });
    expect(mockPrisma.editTask.findMany).not.toHaveBeenCalled();
  });

  it("caps each bucket at 200 rows and orders by createdAt asc", async () => {
    await getEditorPoolQueue("editor-A", "brand-1");
    for (const c of captured.calls) {
      expect(c.take).toBe(200);
      expect(c.orderBy).toEqual({ createdAt: "asc" });
    }
  });
});

describe("getEditorPoolQueue — revision note + row shape", () => {
  it("surfaces the persisted VA revision note + bumped count so the editor sees WHY", async () => {
    store.tasks = [
      makeTask({
        id: "reopened",
        scheduledPostId: "abcdef123456",
        status: "CLAIMED",
        editorUserId: "editor-A",
        brandId: "brand-1",
        revisionNote: "Tighten the first 3 seconds — hook is too slow.",
        editRevisionCount: 2,
        claimedAt: new Date("2026-07-08T02:00:00.000Z"),
      }),
    ];
    const queue = await getEditorPoolQueue("editor-A", "brand-1");
    const row = queue.claimed[0];
    expect(row.revisionNote).toBe("Tighten the first 3 seconds — hook is too slow.");
    expect(row.editRevisionCount).toBe(2);
    expect(row.rugcCode).toBe("RUGC-ABCDEF");
    expect(row.claimedAt).toBe("2026-07-08T02:00:00.000Z");
    expect(row.boardHref).toBe("/editor/creator-1");
    expect(row.caption).toBe("caption text");
    expect(row.script).toBe("hook line");
    expect(row.campaign).toEqual({ id: "camp-1", name: "Summer", brandName: "Acme" });
  });

  it("parses a full reference-video snapshot but yields null when it carries no previewable media", async () => {
    store.tasks = [
      makeTask({
        id: "withref",
        status: "AVAILABLE",
        brandId: "brand-1",
        createdAt: new Date("2026-07-08T00:00:00Z"),
        scheduledPost: {
          script: null,
          description: null,
          referenceVideoSnapshot: {
            title: "Trend A",
            thumbnailUrl: "https://x/t.jpg",
            videoUrl: "https://x/v.mp4",
            platform: "tiktok",
          },
        },
      }),
      makeTask({
        id: "emptyref",
        status: "AVAILABLE",
        brandId: "brand-1",
        createdAt: new Date("2026-07-08T00:01:00Z"),
        scheduledPost: {
          script: null,
          description: null,
          // Only a platform string — no title/thumbnail/video → not previewable.
          referenceVideoSnapshot: { platform: "tiktok" },
        },
      }),
    ];
    const queue = await getEditorPoolQueue("editor-A", "brand-1");
    const withRef = queue.available.find((r) => r.id === "withref");
    const emptyRef = queue.available.find((r) => r.id === "emptyref");
    expect(withRef?.referenceVideo).toEqual({
      title: "Trend A",
      thumbnailUrl: "https://x/t.jpg",
      videoUrl: "https://x/v.mp4",
      platform: "tiktok",
    });
    expect(emptyRef?.referenceVideo).toBeNull();
  });
});

describe("getEditorPoolQueue — MONEY-FREE (editor convention)", () => {
  it("never SELECTs a pay/earnings/token field and DOES select the workflow whitelist", async () => {
    await getEditorPoolQueue("editor-A", "brand-1");
    for (const call of captured.calls) {
      const keys = deepKeys(call.select);
      const leaked = keys.filter((k) => MONEY_KEY.test(k));
      expect(leaked).toEqual([]);
      // Positive assertion: the whitelist the editor actually needs is present.
      expect(keys).toContain("revisionNote");
      expect(keys).toContain("status");
      expect(keys).toContain("scheduledPostId");
    }
  });

  it("emitted rows expose no money-bearing key", async () => {
    store.tasks = [makeTask({ id: "r1", status: "AVAILABLE", brandId: "brand-1" })];
    const queue = await getEditorPoolQueue("editor-A", "brand-1");
    const keys = deepKeys(queue.available[0]);
    expect(keys.filter((k) => MONEY_KEY.test(k))).toEqual([]);
  });
});

// ─────────────────── C. ROUTE GUARD — fail-closed + IDOR pass-through ───────
//
// The route is driven through the REAL getEditorPoolQueue (backed by the same
// mocked Prisma as section B). We do NOT mock pool-queue — a vi.mock of it would
// be hoisted and also poison section B's real import. Mocking only requireEditor
// gives an end-to-end assertion that the route honours the session scope.

const requireEditorMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/editor/auth", () => ({
  requireEditor: () => requireEditorMock(),
}));

const { GET } = await import("@/app/api/editor/queue/route");

describe("GET /api/editor/queue — auth gate + scope pass-through", () => {
  beforeEach(() => {
    requireEditorMock.mockReset();
  });

  it("returns the guard's 401 and NEVER touches the DB for an anon caller", async () => {
    const { NextResponse } = await import("next/server");
    requireEditorMock.mockResolvedValue({
      userId: null,
      brandId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await GET();
    expect(res.status).toBe(401);
    expect(mockPrisma.editTask.findMany).not.toHaveBeenCalled();
  });

  it("returns the guard's 403 for a non-editor and NEVER touches the DB", async () => {
    const { NextResponse } = await import("next/server");
    requireEditorMock.mockResolvedValue({
      userId: null,
      brandId: null,
      error: NextResponse.json({ error: "Editor access required" }, { status: 403 }),
    });
    const res = await GET();
    expect(res.status).toBe(403);
    expect(mockPrisma.editTask.findMany).not.toHaveBeenCalled();
  });

  it("scopes the pool to the SESSION's (userId, brandId) end-to-end — another editor's claimed set in the same org does not leak into the response", async () => {
    requireEditorMock.mockResolvedValue({
      userId: "editor-A",
      brandId: "brand-1",
      creatorUserIds: [],
      isHeadEditor: false,
      error: null,
    });
    store.tasks = [
      makeTask({ id: "avail-b1", scheduledPostId: "p-a1", status: "AVAILABLE", brandId: "brand-1", editorUserId: null }),
      makeTask({ id: "avail-b2", scheduledPostId: "p-a2", status: "AVAILABLE", brandId: "brand-2", editorUserId: null }),
      makeTask({ id: "claim-me", scheduledPostId: "p-c1", status: "CLAIMED", brandId: "brand-1", editorUserId: "editor-A", claimedAt: new Date("2026-07-08T01:00:00Z") }),
      makeTask({ id: "claim-other", scheduledPostId: "p-c2", status: "CLAIMED", brandId: "brand-1", editorUserId: "editor-B", claimedAt: new Date("2026-07-08T01:00:00Z") }),
    ];

    const res = await GET();
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      available: Array<{ id: string }>;
      claimed: Array<{ id: string }>;
    };
    expect(body.available.map((r) => r.id)).toEqual(["avail-b1"]);
    expect(body.claimed.map((r) => r.id)).toEqual(["claim-me"]);

    // The real query used the session scope, not a caller-supplied one — plus the
    // S1(d) live creator-membership predicate on top.
    const claimWhere = captured.calls.find((c) => c.where.status === "CLAIMED")?.where;
    expect(claimWhere).toEqual({
      brandId: "brand-1",
      editorUserId: "editor-A",
      status: "CLAIMED",
      creator: { creatorMemberships: { some: { brandId: "brand-1" } } },
    });
  });
});
