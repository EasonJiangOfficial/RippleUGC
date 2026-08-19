/**
 * Org-level editor exclusivity (User.editorsExclusive) — the CLAIM-DOOR-ONLY
 * contract.
 *
 * Owner, 2026-08-18: "The organization sets it so that editors cannot edit for
 * other people outside of the organization."
 *
 * And the owner's STANDING ruling that constrains where the check may live:
 * work already in flight FINISHES. Switching the flag on blocks only NEW work.
 * If the restriction were read anywhere on the delivery path, an in-flight job
 * would become unfinishable and the editor would not get paid for work they
 * already did. So this file pins two things:
 *
 *   1. BEHAVIOUR — off means work anywhere; on blocks NEW outside work at the
 *      claim door and the assign door; an ALREADY-CLAIMED task still delivers
 *      and an ALREADY-EXISTING assignment still re-asserts, after the flip.
 *   2. STRUCTURE — a source-level proof that no delivery module imports
 *      lib/editor/exclusivity at all. Behaviour tests can be satisfied by a
 *      check that happens to be unreachable today; this one cannot rot quietly,
 *      because adding the import anywhere on the delivery path fails it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const seatFindMany = vi.hoisted(() => vi.fn());
const assignmentFindUnique = vi.hoisted(() => vi.fn());
const assignmentUpsert = vi.hoisted(() => vi.fn());
const btmFindFirst = vi.hoisted(() => vi.fn());
const bmFindFirst = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    brandTeamMember: {
      findMany: (...a: unknown[]) => seatFindMany(...a),
      findFirst: (...a: unknown[]) => btmFindFirst(...a),
    },
    brandMembership: { findFirst: (...a: unknown[]) => bmFindFirst(...a) },
    editorAssignment: {
      findUnique: (...a: unknown[]) => assignmentFindUnique(...a),
      upsert: (...a: unknown[]) => assignmentUpsert(...a),
    },
    user: { findUnique: vi.fn() },
    $transaction: vi.fn(),
  },
}));

import {
  findBlockingExclusiveOrg,
  findExclusiveEditorOrgs,
  editorExclusivityError,
  editorExclusivityNotice,
} from "@/lib/editor/exclusivity";
import { assignEditorToStudent } from "@/lib/editor/assignments";
import { prisma } from "@/lib/prisma";

const EDITOR = "editor-1";
const ORG_STRICT = "org-strict";
const ORG_OTHER = "org-other";
const CREATOR = "creator-1";

/** A seat row shaped as findExclusiveEditorOrgs' select returns it. */
function exclusiveSeat(brandId: string, name: string) {
  return { brandId, brand: { brandName: name, name: null } };
}

/**
 * Faithful mock: the DB returns only seats whose org actually has the flag on,
 * because the query filters `brand: { editorsExclusive: true }`. `exclusive` is
 * therefore the set of the editor's seats that are exclusive.
 */
function seatsWithExclusivity(exclusive: { id: string; name: string }[]) {
  seatFindMany.mockImplementation(async (args: { where: { brand?: unknown } }) => {
    // Guard the predicate itself — if the flag filter is ever dropped, EVERY
    // seat would come back and every editor would be treated as exclusive.
    expect(args.where.brand).toEqual({ editorsExclusive: true });
    return exclusive.map((o) => exclusiveSeat(o.id, o.name));
  });
}

describe("findExclusiveEditorOrgs — reads seats, never the flag alone", () => {
  beforeEach(() => vi.clearAllMocks());

  it("only considers orgs the editor actually holds an EDITOR seat in", async () => {
    seatsWithExclusivity([{ id: ORG_STRICT, name: "Strict Co" }]);

    const orgs = await findExclusiveEditorOrgs(prisma, EDITOR);

    expect(orgs).toEqual([{ id: ORG_STRICT, name: "Strict Co" }]);
    const where = seatFindMany.mock.calls[0][0].where;
    expect(where.userId).toBe(EDITOR);
    expect(where.role.in).toEqual(
      expect.arrayContaining(["EDITOR", "HEAD_EDITOR"]),
    );
  });

  it("falls back to the account name when the org has no brandName", async () => {
    seatFindMany.mockResolvedValue([
      { brandId: ORG_STRICT, brand: { brandName: null, name: "Fallback Co" } },
    ]);
    expect(await findExclusiveEditorOrgs(prisma, EDITOR)).toEqual([
      { id: ORG_STRICT, name: "Fallback Co" },
    ]);
  });
});

describe("findBlockingExclusiveOrg — the rule", () => {
  beforeEach(() => vi.clearAllMocks());

  it("DEFAULT (no exclusive seat): the editor may work anywhere on Ripple", async () => {
    seatsWithExclusivity([]);
    expect(await findBlockingExclusiveOrg(prisma, EDITOR, ORG_OTHER)).toBeNull();
    expect(await findBlockingExclusiveOrg(prisma, EDITOR, null)).toBeNull();
  });

  it("EXCLUSIVITY ON: work INSIDE the exclusive org is still allowed", async () => {
    seatsWithExclusivity([{ id: ORG_STRICT, name: "Strict Co" }]);
    expect(
      await findBlockingExclusiveOrg(prisma, EDITOR, ORG_STRICT),
    ).toBeNull();
  });

  it("EXCLUSIVITY ON: work OUTSIDE the exclusive org is blocked, and names the org", async () => {
    seatsWithExclusivity([{ id: ORG_STRICT, name: "Strict Co" }]);
    expect(await findBlockingExclusiveOrg(prisma, EDITOR, ORG_OTHER)).toEqual({
      id: ORG_STRICT,
      name: "Strict Co",
    });
  });

  it("EXCLUSIVITY ON: an org-less (brand-null) pool task counts as OUTSIDE", async () => {
    seatsWithExclusivity([{ id: ORG_STRICT, name: "Strict Co" }]);
    expect(await findBlockingExclusiveOrg(prisma, EDITOR, null)).not.toBeNull();
  });

  it("TWO exclusive seats fail CLOSED — each org's promise is kept, neither is silently dropped", async () => {
    seatsWithExclusivity([
      { id: ORG_STRICT, name: "Strict Co" },
      { id: ORG_OTHER, name: "Other Co" },
    ]);
    // Whichever org is targeted, the OTHER exclusive org still forbids it.
    expect(
      await findBlockingExclusiveOrg(prisma, EDITOR, ORG_STRICT),
    ).toEqual({ id: ORG_OTHER, name: "Other Co" });
    expect(await findBlockingExclusiveOrg(prisma, EDITOR, ORG_OTHER)).toEqual({
      id: ORG_STRICT,
      name: "Strict Co",
    });
  });
});

describe("copy", () => {
  it("the refusal says in-flight work still finishes, so nobody thinks they lost it", () => {
    const message = editorExclusivityError("Strict Co");
    expect(message).toContain("Strict Co");
    expect(message).toMatch(/already started/i);
  });

  it("the join notice states the restriction and that prior work is safe", () => {
    const notice = editorExclusivityNotice("Strict Co");
    expect(notice).toContain("Strict Co");
    expect(notice).toMatch(/only take on new editing work/i);
    expect(notice).toMatch(/already started/i);
  });

  it("no em dashes in user-facing copy", () => {
    expect(editorExclusivityError("Strict Co")).not.toContain("—");
    expect(editorExclusivityNotice("Strict Co")).not.toContain("—");
  });
});

describe("assignEditorToStudent — the ASSIGN door", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Both memberships valid, so only exclusivity can decide the outcome.
    btmFindFirst.mockResolvedValue({ id: "seat-1" });
    bmFindFirst.mockResolvedValue({ id: "membership-1" });
    assignmentUpsert.mockResolvedValue({ id: "assignment-1" });
  });

  it("exclusivity OFF: a NEW assignment outside the org succeeds", async () => {
    seatsWithExclusivity([]);
    assignmentFindUnique.mockResolvedValue(null);

    const result = await assignEditorToStudent(ORG_OTHER, EDITOR, CREATOR);

    expect(result.status).toBe("ok");
  });

  it("exclusivity ON: a NEW assignment outside the exclusive org is REFUSED", async () => {
    seatsWithExclusivity([{ id: ORG_STRICT, name: "Strict Co" }]);
    assignmentFindUnique.mockResolvedValue(null);

    const result = await assignEditorToStudent(ORG_OTHER, EDITOR, CREATOR);

    expect(result.status).toBe("exclusive-elsewhere");
    expect(result.status === "exclusive-elsewhere" && result.message).toContain(
      "Strict Co",
    );
    // Refused BEFORE any write.
    expect(assignmentUpsert).not.toHaveBeenCalled();
  });

  it("exclusivity ON: an assignment INSIDE the exclusive org still succeeds", async () => {
    seatsWithExclusivity([{ id: ORG_STRICT, name: "Strict Co" }]);
    assignmentFindUnique.mockResolvedValue(null);

    const result = await assignEditorToStudent(ORG_STRICT, EDITOR, CREATOR);

    expect(result.status).toBe("ok");
  });

  it("IN FLIGHT: an assignment that ALREADY EXISTS still re-asserts after the flip", async () => {
    // The editor was assigned to this student BEFORE the org went exclusive.
    // Refusing the idempotent re-assert would strand work already underway.
    seatsWithExclusivity([{ id: ORG_STRICT, name: "Strict Co" }]);
    assignmentFindUnique.mockResolvedValue({ id: "assignment-existing" });

    const result = await assignEditorToStudent(ORG_OTHER, EDITOR, CREATOR);

    expect(result.status).toBe("ok");
    expect(assignmentUpsert).toHaveBeenCalled();
    // The exclusivity query is not even run for an existing link.
    expect(seatFindMany).not.toHaveBeenCalled();
  });
});

/**
 * STRUCTURAL PROOF — claim-only.
 *
 * Every module on the DELIVERY path. If any of them ever imports
 * lib/editor/exclusivity, an org flipping the flag can strand an in-flight edit
 * and an editor's pay, so this list is the fence.
 */
const DELIVERY_MODULES = [
  "lib/editor/pool-submit.ts", // submit / deliver
  "lib/editor/workflow.ts", // START/FINISH/PAUSE/RESUME transitions
  "lib/editor/task-detach.ts", // editor departure -> release
  "lib/editor/breaks.ts", // net-time accounting (pay)
  "lib/editor/locked-post.ts", // the submit row lock
  "app/api/editor/tasks/[id]/submit/route.ts",
  "app/api/editor/videos/[id]/route.ts",
];

/** The ONLY two modules allowed to read the flag. */
const CLAIM_DOORS = ["lib/editor/pool.ts", "lib/editor/assignments.ts"];

describe("STRUCTURE: the exclusivity check is CLAIM-ONLY", () => {
  const root = join(__dirname, "..", "..", "..");
  const read = (rel: string) => readFileSync(join(root, rel), "utf8");

  it.each(DELIVERY_MODULES)(
    "%s never imports lib/editor/exclusivity",
    (rel) => {
      const path = join(root, rel);
      // A moved/renamed delivery module must be noticed, not silently skipped.
      expect(existsSync(path), `${rel} is missing — update this list`).toBe(
        true,
      );
      // Match the IMPORT SPECIFIER, not prose — several of these files
      // legitimately mention the module in a comment explaining why they must
      // NOT read it, and that documentation must not fail the guard.
      expect(read(rel)).not.toMatch(
        /(from|require\()\s*["']@\/lib\/editor\/exclusivity["']/,
      );
    },
  );

  it.each(CLAIM_DOORS)("%s DOES read the flag (the check is live)", (rel) => {
    expect(read(rel)).toMatch(/from\s+["']@\/lib\/editor\/exclusivity["']/);
  });

  it("acceptEditTask reads it and submitEditTask does not — same barrel, opposite doors", () => {
    expect(read("lib/editor/pool.ts")).toMatch(/findExclusiveEditorOrgs/);
    expect(read("lib/editor/pool-submit.ts")).not.toMatch(
      /findExclusiveEditorOrgs|findBlockingExclusiveOrg/,
    );
  });

  it("no payout module reads the flag", () => {
    // Guards the money path by NAME, not by the delivery list above.
    const payout = join(root, "lib/payout");
    if (!existsSync(payout)) return;
    const hits = require("node:child_process")
      .execSync(
        `grep -rl "editor/exclusivity" ${JSON.stringify(payout)} || true`,
        { encoding: "utf8" },
      )
      .trim();
    expect(hits).toBe("");
  });
});
