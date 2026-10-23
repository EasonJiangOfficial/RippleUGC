/**
 * H7 — the community team page staffed the WRONG ORG.
 *
 * `components/va/VaManager.tsx` hardcoded `/api/brand/team/va-assignments`,
 * whose org comes from `requireBrandSession()` — brand-PREFERRED. On
 * /community/team?tab=vas the overview half listed the COMMUNITY's VAs while
 * the assignment half listed (and wrote to) the BRAND's, for anyone holding
 * OWNER/MANAGER in both org kinds.
 *
 * Two halves are locked down here:
 *  1. the shared org-scoping helpers in lib/va/assignments.ts (the tenancy
 *     boundary the new community route depends on), and
 *  2. the wiring — the community route exists and resolves a COMMUNITY org,
 *     and VaManager no longer hardcodes an org's endpoint.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const teamMemberFindFirst = vi.hoisted(() => vi.fn());
const membershipFindFirst = vi.hoisted(() => vi.fn());
const assignmentFindUnique = vi.hoisted(() => vi.fn());
const assignmentFindFirst = vi.hoisted(() => vi.fn());
const assignmentCount = vi.hoisted(() => vi.fn());
const assignmentCreate = vi.hoisted(() => vi.fn());
const assignmentDelete = vi.hoisted(() => vi.fn());
const vaProfileFindUnique = vi.hoisted(() => vi.fn());

const tx = vi.hoisted(() => ({
  brandTeamMember: { findFirst: (...a: unknown[]) => teamMemberFindFirst(...a) },
  brandMembership: { findFirst: (...a: unknown[]) => membershipFindFirst(...a) },
  vaAssignment: {
    findUnique: (...a: unknown[]) => assignmentFindUnique(...a),
    count: (...a: unknown[]) => assignmentCount(...a),
    create: (...a: unknown[]) => assignmentCreate(...a),
  },
  vaProfile: { findUnique: (...a: unknown[]) => vaProfileFindUnique(...a) },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: (fn: (t: typeof tx) => Promise<void>) => fn(tx),
    vaAssignment: {
      findFirst: (...a: unknown[]) => assignmentFindFirst(...a),
      delete: (...a: unknown[]) => assignmentDelete(...a),
    },
    brandTeamMember: { findMany: vi.fn() },
    brandMembership: { findMany: vi.fn() },
  },
}));

import { assignVaToCreator, unassignVaCreator } from "@/lib/va/assignments";

const ORG = "community-org";
const VA = "va-1";
const CREATOR = "creator-1";

beforeEach(() => {
  vi.clearAllMocks();
  teamMemberFindFirst.mockResolvedValue({ id: "seat-1" });
  membershipFindFirst.mockResolvedValue({ id: "member-1" });
  assignmentFindUnique.mockResolvedValue(null);
  vaProfileFindUnique.mockResolvedValue(null);
  assignmentCount.mockResolvedValue(0);
  assignmentCreate.mockResolvedValue({ id: "assign-1" });
});

describe("assignVaToCreator — org scoping", () => {
  it("assigns when both ends belong to the acting org", async () => {
    const result = await assignVaToCreator(ORG, VA, CREATOR);
    expect(result).toEqual({ status: "ok" });
    // Both membership probes are bounded by the acting org id.
    expect(teamMemberFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ brandId: ORG, userId: VA, role: "VA" }),
      }),
    );
    expect(membershipFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ brandId: ORG, creatorId: CREATOR }),
      }),
    );
  });

  it("refuses a VA who is not staff of this org", async () => {
    teamMemberFindFirst.mockResolvedValue(null);
    expect(await assignVaToCreator(ORG, VA, CREATOR)).toEqual({
      status: "invalid-va",
    });
    expect(assignmentCreate).not.toHaveBeenCalled();
  });

  it("refuses a creator who is not a member of this org", async () => {
    membershipFindFirst.mockResolvedValue(null);
    expect(await assignVaToCreator(ORG, VA, CREATOR)).toEqual({
      status: "invalid-creator",
    });
    expect(assignmentCreate).not.toHaveBeenCalled();
  });

  it("is idempotent when the same link already exists", async () => {
    assignmentFindUnique.mockResolvedValue({ vaUserId: VA });
    expect(await assignVaToCreator(ORG, VA, CREATOR)).toEqual({ status: "ok" });
    expect(assignmentCreate).not.toHaveBeenCalled();
  });

  it("reports the creator as taken when another VA holds them", async () => {
    assignmentFindUnique.mockResolvedValue({ vaUserId: "other-va" });
    expect(await assignVaToCreator(ORG, VA, CREATOR)).toEqual({
      status: "taken",
    });
  });

  it("enforces the per-VA cap", async () => {
    vaProfileFindUnique.mockResolvedValue({ maxCreators: 2 });
    assignmentCount.mockResolvedValue(2);
    expect(await assignVaToCreator(ORG, VA, CREATOR)).toEqual({
      status: "cap",
      cap: 2,
    });
    expect(assignmentCreate).not.toHaveBeenCalled();
  });
});

describe("unassignVaCreator — org scoping", () => {
  it("deletes only an assignment whose BOTH ends sit in this org", async () => {
    assignmentFindFirst.mockResolvedValue({ id: "assign-1" });
    expect(await unassignVaCreator(ORG, CREATOR)).toBe(true);

    const where = assignmentFindFirst.mock.calls[0][0].where;
    expect(where.creatorUserId).toBe(CREATOR);
    expect(where.creator.creatorMemberships.some.brandId).toBe(ORG);
    expect(where.va.teamMemberships.some).toEqual({
      brandId: ORG,
      role: "VA",
    });
    expect(assignmentDelete).toHaveBeenCalledWith({ where: { id: "assign-1" } });
  });

  it("reports not-found (and deletes nothing) for a foreign assignment", async () => {
    assignmentFindFirst.mockResolvedValue(null);
    expect(await unassignVaCreator(ORG, CREATOR)).toBe(false);
    expect(assignmentDelete).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------ */
/* Wiring — the half that actually caused H7.                          */
/* ------------------------------------------------------------------ */

function readRepoFile(relative: string): string {
  return readFileSync(join(process.cwd(), relative), "utf8");
}

describe("community team assignment wiring", () => {
  it("VaManager takes an assignEndpoint instead of hardcoding one org", () => {
    const source = readRepoFile("components/va/VaManager.tsx");
    expect(source).toContain("assignEndpoint");
    // No bare fetch of a brand URL left in the body.
    expect(source).not.toMatch(/fetch\(\s*["'`]\/api\/brand\//);
  });

  it.each([
    "app/api/community/team/va-assignments/route.ts",
    "app/api/community/team/editor-assignments/route.ts",
  ])("%s resolves a COMMUNITY org, never a brand-preferred one", (path) => {
    const source = readRepoFile(path);
    expect(source).toContain("requireCommunityLeader");
    // Never CALLS the brand-preferred session helper. (The docblock names it
    // as the bug being fixed, so match the call site, not the mention.)
    expect(source).not.toMatch(/await\s+requireBrandSession\s*\(/);
    expect(source).not.toMatch(/from "@\/lib\/brand-auth"/);
    // Mutations re-check the true OWNER/MANAGER role, like the brand twin.
    expect(source).toContain("requireTeamInviteManager");
    for (const method of ["GET", "POST", "DELETE"]) {
      expect(source).toContain(`export async function ${method}(`);
    }
  });
});
