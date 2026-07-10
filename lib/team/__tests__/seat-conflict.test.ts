/**
 * Tests for lib/team/seat-conflict.ts — the shared cross-org confined-seat
 * predicate used by BOTH staff doors (invite in provision.ts, role change in
 * manage.ts).
 *
 * The findFirst mock is a WHERE-RESPECTING fake over a small in-memory
 * BrandTeamMember table, so these tests actually exercise the query the guard
 * builds — in particular the load-bearing `brandId: { not: orgId }` scope (a
 * same-org seat must NOT count) and the role `in` filter (MANAGER must NOT
 * count). A resolved-value mock could not tell those mutations apart.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

interface Row {
  userId: string;
  brandId: string;
  role: string;
}

const state = vi.hoisted(() => ({ rows: [] as Row[] }));

const findFirst = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: { brandTeamMember: { findFirst } },
}));

import {
  findCrossOrgConfinedSeat,
  isConfinedStaffRole,
  CONFINED_STAFF_ROLES,
  CROSS_ORG_STAFF_ERROR,
} from "@/lib/team/seat-conflict";

const USER = "u-1";

beforeEach(() => {
  vi.clearAllMocks();
  state.rows = [];
  // A faithful-enough Prisma findFirst: applies the userId equality, the role
  // `in` filter, and the `brandId: { not }` scope exactly as the real query
  // would, over `state.rows`.
  findFirst.mockImplementation(
    async ({
      where,
    }: {
      where: {
        userId?: string;
        role?: { in?: string[] };
        brandId?: { not?: string };
      };
    }) => {
      const hit = state.rows.find(
        (r) =>
          (where.userId === undefined || r.userId === where.userId) &&
          (where.role?.in === undefined || where.role.in.includes(r.role)) &&
          (where.brandId?.not === undefined || r.brandId !== where.brandId.not),
      );
      return hit ? { role: hit.role } : null;
    },
  );
});

describe("isConfinedStaffRole", () => {
  it("is true for VA / EDITOR / HEAD_EDITOR, false for MANAGER / OWNER / junk", () => {
    for (const r of CONFINED_STAFF_ROLES) expect(isConfinedStaffRole(r)).toBe(true);
    expect(CONFINED_STAFF_ROLES).toEqual(["VA", "EDITOR", "HEAD_EDITOR"]);
    expect(isConfinedStaffRole("MANAGER")).toBe(false);
    expect(isConfinedStaffRole("OWNER")).toBe(false);
    expect(isConfinedStaffRole("")).toBe(false);
  });
});

describe("CROSS_ORG_STAFF_ERROR", () => {
  it("names the constraint without disclosing the other org's identity", () => {
    expect(CROSS_ORG_STAFF_ERROR).toMatch(/another Ripple team/i);
    // Actionable, and org-agnostic (no org id / name is interpolated).
    expect(CROSS_ORG_STAFF_ERROR).toMatch(/admin/i);
  });
});

describe("findCrossOrgConfinedSeat", () => {
  it("returns the role when a confined seat exists in ANOTHER org", async () => {
    state.rows = [{ userId: USER, brandId: "org-A", role: "VA" }];
    expect(await findCrossOrgConfinedSeat("org-B", USER)).toBe("VA");
  });

  it("SCOPED, not a blanket ban: a confined seat in THE SAME org is NOT a conflict", async () => {
    // The account's ONLY VA seat is in org-A; asking about org-A must return
    // null (the idempotent same-org case). If the guard dropped its
    // `brandId: { not }` scope this would wrongly report a conflict.
    state.rows = [{ userId: USER, brandId: "org-A", role: "VA" }];
    expect(await findCrossOrgConfinedSeat("org-A", USER)).toBeNull();
  });

  it.each(["EDITOR", "HEAD_EDITOR"] as const)(
    "detects a cross-org %s seat (editors resolve oldest-seat identically to VAs)",
    async (role) => {
      state.rows = [{ userId: USER, brandId: "org-A", role }];
      expect(await findCrossOrgConfinedSeat("org-B", USER)).toBe(role);
    },
  );

  it("IGNORES a MANAGER seat in another org (managers are not confined)", async () => {
    state.rows = [{ userId: USER, brandId: "org-A", role: "MANAGER" }];
    expect(await findCrossOrgConfinedSeat("org-B", USER)).toBeNull();
  });

  it("ignores another USER's cross-org confined seat", async () => {
    state.rows = [{ userId: "someone-else", brandId: "org-A", role: "VA" }];
    expect(await findCrossOrgConfinedSeat("org-B", USER)).toBeNull();
  });

  it("returns null when the account holds no seats at all", async () => {
    state.rows = [];
    expect(await findCrossOrgConfinedSeat("org-B", USER)).toBeNull();
  });
});
