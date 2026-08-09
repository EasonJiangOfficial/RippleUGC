/**
 * END-TO-END PRIVACY: the entry Discord's `/note` writes must not come back out
 * of the creator-facing reader.
 *
 * The structure guard proves the SOURCE carries the scope and the unit tests
 * prove each WHERE clause is shaped right. This test closes the loop
 * differently, and is the one that would still catch the bug if both of those
 * were somehow satisfied: it takes the EXACT row `/note` writes, feeds it to a
 * fake Prisma that HONESTLY APPLIES the `where` predicate the reader supplies,
 * and asserts the student's own progress view comes back empty.
 *
 * A mocked `findMany` that ignores `where` (which is what every other test in
 * this area necessarily uses) cannot detect a missing filter at all — it hands
 * back whatever it was told to. This one can.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

interface FakeRow {
  id: string;
  brandId: string;
  creatorId: string;
  authorRole: "MEMBER" | "LEADER";
  authorUserId: string;
  entryDate: Date;
  body: string;
  visibility: "SHARED" | "PRIVATE";
  createdAt: Date;
  updatedAt: Date;
}

/** The table, populated per-test. */
const table: FakeRow[] = [];

/** Apply a Prisma-ish `where` for the handful of operators this reader uses. */
function matches(row: FakeRow, where: Record<string, unknown>): boolean {
  for (const [key, cond] of Object.entries(where)) {
    const value = (row as unknown as Record<string, unknown>)[key];
    if (cond !== null && typeof cond === "object" && "in" in (cond as object)) {
      if (!(cond as { in: unknown[] }).in.includes(value)) return false;
    } else if (value !== cond) {
      return false;
    }
  }
  return true;
}

const progressFindMany = vi.fn(({ where }: { where: Record<string, unknown> }) =>
  Promise.resolve(table.filter((r) => matches(r, where))),
);

vi.mock("@/lib/prisma", () => ({
  prisma: {
    brandMembership: {
      findMany: vi.fn(() =>
        Promise.resolve([
          { brandId: "org-1", brand: { name: "Skool", brandName: null } },
        ]),
      ),
    },
    progressLogEntry: {
      findMany: (a: { where: Record<string, unknown> }) => progressFindMany(a),
      create: vi.fn(),
      findFirst: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
}));

import { getProgressLogEntriesForMember } from "@/lib/community/member-progress-log";

function row(over: Partial<FakeRow>): FakeRow {
  return {
    id: "e1",
    brandId: "org-1",
    creatorId: "student-1",
    authorRole: "LEADER",
    authorUserId: "manager-1",
    entryDate: new Date("2026-08-09T00:00:00.000Z"),
    body: "seemed flat on the call",
    visibility: "SHARED",
    createdAt: new Date("2026-08-09T09:00:00.000Z"),
    updatedAt: new Date("2026-08-09T09:00:00.000Z"),
    ...over,
  };
}

beforeEach(() => {
  table.length = 0;
  progressFindMany.mockClear();
});

describe("a PRIVATE leader note never reaches the student it is about", () => {
  it("*** the student's own progress view excludes it entirely ***", async () => {
    table.push(
      row({ id: "private-1", visibility: "PRIVATE", body: "chase the missed call" }),
    );
    const entries = await getProgressLogEntriesForMember("student-1");
    expect(entries).toEqual([]);
    // And the body text is nowhere in the response, not merely flagged.
    expect(JSON.stringify(entries)).not.toContain("chase the missed call");
  });

  it("still returns the SHARED entries alongside it (it filters, it doesn't break)", async () => {
    table.push(row({ id: "private-1", visibility: "PRIVATE", body: "secret" }));
    table.push(row({ id: "shared-1", visibility: "SHARED", body: "great work" }));
    table.push(
      row({
        id: "own-1",
        visibility: "SHARED",
        authorRole: "MEMBER",
        authorUserId: "student-1",
        body: "posted a reel",
      }),
    );
    const entries = await getProgressLogEntriesForMember("student-1");
    expect(entries.map((e) => e.id).sort()).toEqual(["own-1", "shared-1"]);
    expect(JSON.stringify(entries)).not.toContain("secret");
  });

  it("the historic default is preserved: a pre-migration SHARED note is still visible", async () => {
    // Every row that existed before the column got 'SHARED'. Students must keep
    // seeing the history they can already see — hiding it would be a worse
    // failure than the leak this feature closes.
    table.push(row({ id: "legacy-1", visibility: "SHARED", body: "keep going" }));
    const entries = await getProgressLogEntriesForMember("student-1");
    expect(entries.map((e) => e.id)).toEqual(["legacy-1"]);
  });

  it("the fake honestly applies `where` — the harness itself can fail", async () => {
    // If this predicate engine ignored `where`, the assertions above would pass
    // even with the filter deleted. Prove it filters.
    table.push(row({ id: "other-org", brandId: "org-999" }));
    expect(await getProgressLogEntriesForMember("student-1")).toEqual([]);
    expect(progressFindMany.mock.calls[0][0].where.visibility).toBe("SHARED");
  });
});
