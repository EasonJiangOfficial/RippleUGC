/**
 * EDITOR → ORG APPLICATIONS.
 *
 * The headline assertion in here is the one V2 got wrong: A DECLINE IS NOT A
 * BAN. V2 put a PLAIN `UNIQUE (brandId, editorUserId)` on this table, so the
 * first decline permanently barred that editor from ever applying to that org
 * again — a lifetime ban minted by a single click, with no way to undo it. Main
 * uses a PARTIAL unique scoped to `WHERE status = 'PENDING'`, and this file
 * pins BOTH halves of that:
 *
 *   1. STRUCTURE — the migration still carries the `WHERE "status" = 'PENDING'`
 *      clause. Behaviour tests run against a mock and would happily pass against
 *      a plain unique, so the constraint itself is read off disk.
 *   2. BEHAVIOUR — `applyToOrg` does not itself refuse an editor whose previous
 *      application was declined. It never reads past applications at all.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const userFindFirst = vi.hoisted(() => vi.fn());
const userFindMany = vi.hoisted(() => vi.fn());
const applicationCreate = vi.hoisted(() => vi.fn());
const applicationFindMany = vi.hoisted(() => vi.fn());
const applicationFindFirst = vi.hoisted(() => vi.fn());
const applicationUpdateMany = vi.hoisted(() => vi.fn());
const seatFindUnique = vi.hoisted(() => vi.fn());
const seatFindFirst = vi.hoisted(() => vi.fn());
const seatCreate = vi.hoisted(() => vi.fn());

const tx = {
  editorOrgApplication: {
    findFirst: (...a: unknown[]) => applicationFindFirst(...a),
    updateMany: (...a: unknown[]) => applicationUpdateMany(...a),
  },
  brandTeamMember: {
    findUnique: (...a: unknown[]) => seatFindUnique(...a),
    findFirst: (...a: unknown[]) => seatFindFirst(...a),
    create: (...a: unknown[]) => seatCreate(...a),
  },
};

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findFirst: (...a: unknown[]) => userFindFirst(...a),
      findMany: (...a: unknown[]) => userFindMany(...a),
    },
    editorOrgApplication: {
      create: (...a: unknown[]) => applicationCreate(...a),
      findMany: (...a: unknown[]) => applicationFindMany(...a),
      findFirst: (...a: unknown[]) => applicationFindFirst(...a),
      updateMany: (...a: unknown[]) => applicationUpdateMany(...a),
    },
    brandTeamMember: {
      findUnique: (...a: unknown[]) => seatFindUnique(...a),
      findFirst: (...a: unknown[]) => seatFindFirst(...a),
      create: (...a: unknown[]) => seatCreate(...a),
    },
    $transaction: (fn: (client: unknown) => unknown) => fn(tx),
  },
}));

import {
  EDITOR_ORG_APPLICATION_ACCEPTED,
  EDITOR_ORG_APPLICATION_DECLINED,
  EDITOR_ORG_APPLICATION_PENDING,
  applyToOrg,
  decideApplication,
  listOrgsForEditor,
} from "@/lib/editor/org-applications";
import { CROSS_ORG_STAFF_ERROR } from "@/lib/team/seat-conflict";

const EDITOR = "editor-1";
const ORG = "org-1";
const REPO_ROOT = join(__dirname, "..", "..", "..");

/** An org row shaped as applyToOrg's select returns it. */
function openOrg(overrides: Record<string, unknown> = {}) {
  return { openToEditorApplications: true, brandTeam: [], ...overrides };
}

beforeEach(() => {
  vi.clearAllMocks();
  applicationCreate.mockResolvedValue({ id: "app-1" });
  applicationUpdateMany.mockResolvedValue({ count: 1 });
  seatFindUnique.mockResolvedValue(null);
  seatFindFirst.mockResolvedValue(null);
  seatCreate.mockResolvedValue({ id: "seat-1" });
});

describe("THE PARTIAL UNIQUE: a decline is not a ban", () => {
  it("the migration constrains PENDING rows ONLY (V2 used a plain unique)", () => {
    const sql = readFileSync(
      join(
        REPO_ROOT,
        "prisma/migrations/20260820180000_editor_workflow_and_identity/migration.sql",
      ),
      "utf8",
    );
    const index = sql
      .split(/;\s*/)
      .find(
        (statement) =>
          statement.includes("UNIQUE INDEX") &&
          statement.includes('"EditorOrgApplication"'),
      );
    expect(index, "no unique index on EditorOrgApplication in the migration").toBeTruthy();
    // The whole point: without this predicate ONE decline bars the editor forever.
    expect(index).toMatch(/WHERE\s+"status"\s*=\s*'PENDING'/);
  });

  it("a DECLINED editor can apply to the same org again", async () => {
    // The org still has an application row from this editor, already declined.
    // Nothing about it may reach the decision below.
    userFindFirst.mockResolvedValue(openOrg());

    const result = await applyToOrg({ editorUserId: EDITOR, brandId: ORG });

    expect(result).toEqual({ ok: true, applicationId: "app-1" });
    expect(applicationCreate).toHaveBeenCalledTimes(1);
    expect(applicationCreate.mock.calls[0][0].data).toMatchObject({
      brandId: ORG,
      editorUserId: EDITOR,
      status: EDITOR_ORG_APPLICATION_PENDING,
    });
  });

  it("never looks at past applications at all (no status filter to get wrong)", async () => {
    userFindFirst.mockResolvedValue(openOrg());
    await applyToOrg({ editorUserId: EDITOR, brandId: ORG });
    // A read of prior applications is how a "have they been declined?" check
    // would sneak back in. There is none.
    expect(applicationFindMany).not.toHaveBeenCalled();
    expect(applicationFindFirst).not.toHaveBeenCalled();
  });

  it("an OPEN application still loses — the index is the referee, not a read", async () => {
    userFindFirst.mockResolvedValue(openOrg());
    applicationCreate.mockRejectedValue({ code: "P2002" });

    const result = await applyToOrg({ editorUserId: EDITOR, brandId: ORG });

    expect(result).toEqual({
      ok: false,
      status: 409,
      message: expect.stringContaining("already applied"),
    });
  });
});

describe("applyToOrg — the door", () => {
  it("an org that has NOT opted in is a 404 and writes nothing", async () => {
    userFindFirst.mockResolvedValue(openOrg({ openToEditorApplications: false }));

    const result = await applyToOrg({ editorUserId: EDITOR, brandId: ORG });

    expect(result).toMatchObject({ ok: false, status: 404 });
    expect(applicationCreate).not.toHaveBeenCalled();
  });

  it("an unknown org gives the SAME 404 (no org-existence oracle)", async () => {
    userFindFirst.mockResolvedValue(null);
    const missing = await applyToOrg({ editorUserId: EDITOR, brandId: ORG });

    userFindFirst.mockResolvedValue(openOrg({ openToEditorApplications: false }));
    const closed = await applyToOrg({ editorUserId: EDITOR, brandId: ORG });

    expect(missing).toEqual(closed);
  });

  it("refuses an editor who already staffs the org", async () => {
    userFindFirst.mockResolvedValue(openOrg({ brandTeam: [{ id: "seat-1" }] }));

    const result = await applyToOrg({ editorUserId: EDITOR, brandId: ORG });

    expect(result).toMatchObject({ ok: false, status: 409 });
    expect(applicationCreate).not.toHaveBeenCalled();
  });

  it("refuses the org applying to itself", async () => {
    const result = await applyToOrg({ editorUserId: ORG, brandId: ORG });
    expect(result).toMatchObject({ ok: false, status: 400 });
    expect(userFindFirst).not.toHaveBeenCalled();
  });

  it("the platform org is never a target", async () => {
    userFindFirst.mockResolvedValue(openOrg());
    await applyToOrg({ editorUserId: EDITOR, brandId: ORG });
    expect(userFindFirst.mock.calls[0][0].where).toMatchObject({
      id: ORG,
      role: "BRAND",
      isPlatformOrg: false,
    });
  });

  it("a blank pitch is stored as null, not as whitespace", async () => {
    userFindFirst.mockResolvedValue(openOrg());
    await applyToOrg({ editorUserId: EDITOR, brandId: ORG, note: "   " });
    expect(applicationCreate.mock.calls[0][0].data.note).toBeNull();
  });
});

describe("listOrgsForEditor", () => {
  beforeEach(() => userFindMany.mockResolvedValue([]));

  it("hides the platform org and any org the editor already staffs", async () => {
    await listOrgsForEditor(EDITOR);
    const where = userFindMany.mock.calls[0][0].where;
    expect(where.isPlatformOrg).toBe(false);
    expect(where.brandTeam).toEqual({ none: { userId: EDITOR } });
  });

  it("keeps an org the editor already applied to, even once it closes its door", async () => {
    await listOrgsForEditor(EDITOR);
    expect(userFindMany.mock.calls[0][0].where.OR).toEqual([
      { openToEditorApplications: true },
      { editorOrgApplicantsSeen: { some: { editorUserId: EDITOR } } },
    ]);
  });

  it("DISCLOSES exclusivity before applying, and never refuses on it", async () => {
    userFindMany.mockResolvedValue([
      {
        id: ORG,
        name: null,
        brandName: "Strict Co",
        orgType: "BRAND",
        openToEditorApplications: true,
        editorsExclusive: true,
        editorOrgApplicantsSeen: [],
      },
      {
        id: "org-2",
        name: "Relaxed Co",
        brandName: null,
        orgType: "COMMUNITY",
        openToEditorApplications: true,
        editorsExclusive: false,
        editorOrgApplicantsSeen: [],
      },
    ]);

    const listing = await listOrgsForEditor(EDITOR);

    expect(listing[0].exclusivityNotice).toContain("Strict Co");
    expect(listing[0].exclusivityNotice).toMatch(/only take on new editing work/i);
    // Copy rule: no em dashes anywhere a person reads.
    expect(listing[0].exclusivityNotice).not.toContain("—");
    expect(listing[1].exclusivityNotice).toBeNull();
    expect(listing[1].name).toBe("Relaxed Co");
  });
});

describe("decideApplication", () => {
  it("ACCEPT closes the application and mints the EDITOR seat", async () => {
    applicationFindFirst.mockResolvedValue({
      editorUserId: EDITOR,
      status: EDITOR_ORG_APPLICATION_PENDING,
    });

    const result = await decideApplication({
      brandId: ORG,
      applicationId: "app-1",
      decidedByUserId: "manager-1",
      accept: true,
    });

    expect(result).toEqual({
      ok: true,
      status: EDITOR_ORG_APPLICATION_ACCEPTED,
      seatCreated: true,
    });
    expect(seatCreate.mock.calls[0][0].data).toEqual({
      brandId: ORG,
      userId: EDITOR,
      role: "EDITOR",
    });
  });

  it("DECLINE closes the application and mints NOTHING", async () => {
    applicationFindFirst.mockResolvedValue({
      editorUserId: EDITOR,
      status: EDITOR_ORG_APPLICATION_PENDING,
    });

    const result = await decideApplication({
      brandId: ORG,
      applicationId: "app-1",
      decidedByUserId: "manager-1",
      accept: false,
    });

    expect(result).toMatchObject({ status: EDITOR_ORG_APPLICATION_DECLINED });
    expect(seatCreate).not.toHaveBeenCalled();
  });

  it("an existing seat is left alone — accepting never demotes a head editor", async () => {
    applicationFindFirst.mockResolvedValue({
      editorUserId: EDITOR,
      status: EDITOR_ORG_APPLICATION_PENDING,
    });
    seatFindUnique.mockResolvedValue({ id: "seat-existing" });

    const result = await decideApplication({
      brandId: ORG,
      applicationId: "app-1",
      decidedByUserId: "manager-1",
      accept: true,
    });

    expect(result).toMatchObject({ ok: true, seatCreated: false });
    expect(seatCreate).not.toHaveBeenCalled();
  });

  it("TENANCY: the org id fences BOTH the read and the write", async () => {
    applicationFindFirst.mockResolvedValue({
      editorUserId: EDITOR,
      status: EDITOR_ORG_APPLICATION_PENDING,
    });

    await decideApplication({
      brandId: ORG,
      applicationId: "app-1",
      decidedByUserId: "manager-1",
      accept: false,
    });

    expect(applicationFindFirst.mock.calls[0][0].where).toEqual({
      id: "app-1",
      brandId: ORG,
    });
    expect(applicationUpdateMany.mock.calls[0][0].where).toMatchObject({
      id: "app-1",
      brandId: ORG,
      status: EDITOR_ORG_APPLICATION_PENDING,
    });
  });

  it("another org's application is a 404, never a decision", async () => {
    applicationFindFirst.mockResolvedValue(null);

    const result = await decideApplication({
      brandId: ORG,
      applicationId: "app-1",
      decidedByUserId: "manager-1",
      accept: true,
    });

    expect(result).toMatchObject({ ok: false, status: 404 });
    expect(applicationUpdateMany).not.toHaveBeenCalled();
  });

  it("an already-decided application cannot be re-decided", async () => {
    applicationFindFirst.mockResolvedValue({
      editorUserId: EDITOR,
      status: EDITOR_ORG_APPLICATION_ACCEPTED,
    });

    const result = await decideApplication({
      brandId: ORG,
      applicationId: "app-1",
      decidedByUserId: "manager-1",
      accept: false,
    });

    expect(result).toMatchObject({ ok: false, status: 409 });
    expect(applicationUpdateMany).not.toHaveBeenCalled();
  });

  it("two managers clicking at once produce ONE decision (guarded write)", async () => {
    applicationFindFirst.mockResolvedValue({
      editorUserId: EDITOR,
      status: EDITOR_ORG_APPLICATION_PENDING,
    });
    applicationUpdateMany.mockResolvedValue({ count: 0 }); // the loser

    const result = await decideApplication({
      brandId: ORG,
      applicationId: "app-1",
      decidedByUserId: "manager-2",
      accept: true,
    });

    expect(result).toMatchObject({ ok: false, status: 409 });
    expect(seatCreate).not.toHaveBeenCalled();
  });

  it("a conflicting VA seat elsewhere blocks the accept BEFORE any write", async () => {
    applicationFindFirst.mockResolvedValue({
      editorUserId: EDITOR,
      status: EDITOR_ORG_APPLICATION_PENDING,
    });
    seatFindFirst.mockResolvedValue({ role: "VA" });

    const result = await decideApplication({
      brandId: ORG,
      applicationId: "app-1",
      decidedByUserId: "manager-1",
      accept: true,
    });

    expect(result).toEqual({
      ok: false,
      status: 409,
      message: CROSS_ORG_STAFF_ERROR,
    });
    expect(applicationUpdateMany).not.toHaveBeenCalled();
    expect(seatCreate).not.toHaveBeenCalled();
  });
});

describe("the org-side toggle", () => {
  const read = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf8");

  it.each([
    "app/api/brand/settings/route.ts",
    "app/api/community/settings/route.ts",
  ])("%s can read AND write openToEditorApplications", (rel) => {
    const src = read(rel);
    expect(src).toContain("openToEditorApplications: true,");
    expect(src).toContain("openToEditorApplications: z.boolean().optional(),");
  });

  it("the schema default stays false — no org opts in by accident", () => {
    expect(read("prisma/schema.prisma")).toMatch(
      /openToEditorApplications\s+Boolean\s+@default\(false\)/,
    );
  });
});
