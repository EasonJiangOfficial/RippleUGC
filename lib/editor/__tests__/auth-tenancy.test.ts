/**
 * Tenancy contract for `requireEditor` (lib/editor/auth.ts) — the SINGLE
 * chokepoint every /api/editor/* route and the /editor page authorise through.
 *
 * ⚠️ THE CONTRACT CHANGED ON 2026-08-18, DELIBERATELY. This file used to pin
 * "seat resolution picks exactly ONE org" and "a two-seat editor acts as one
 * org". That rule was the bug: an editor in the Ripple platform pool who gained
 * a brand seat lost their entire platform roster, with no switch and no way
 * back. Owner: "Editors should be able to have a platform pool seat and a brand
 * seat and Community seat. It's not that any seat loses. They can co-exist."
 *
 * The property under test is UNCHANGED and is the whole point of this file:
 * an editor may NEVER see or act on a creator from an org they hold NO seat in.
 * What changed is only the size of the permitted set — from one seat to every
 * seat. Two mechanisms carry it, and each is pinned here because losing either
 * is silent:
 *
 *   1. SEAT COLLECTION returns EVERY editor seat in `brandIds`, and a single
 *      PRIMARY seat in `brandId` (a real org beats the platform pool; among
 *      equals the OLDEST wins) used only for org-management defaults.
 *   2. The assignment read is PER-SEAT DOUBLE-SCOPED: an `OR` of
 *      `{ brandId: seat, creator: { creatorMemberships: { some: { brandId:
 *      seat } } } }` pairs. Both halves of each disjunct name the SAME org, so
 *      neither a cross-org row, nor a STALE row for a departed creator, nor a
 *      creator of an org the editor holds no seat in can widen
 *      `creatorUserIds`. A flat `brandId: { in: brandIds }` would let an
 *      assignment in org A satisfy itself with a membership in org B — that is
 *      the exact regression these tests exist to catch.
 *
 * These are guard tests, not behaviour changes — they fail if the scoping is
 * ever loosened.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockGetServerSession = vi.hoisted(() => vi.fn());
const mockResolveEffectiveSession = vi.hoisted(() => vi.fn());
const mockTeamMemberFindMany = vi.hoisted(() => vi.fn());
const mockAssignmentFindMany = vi.hoisted(() => vi.fn());

vi.mock("next-auth", () => ({
  getServerSession: (...args: unknown[]) => mockGetServerSession(...args),
}));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/admin/effective-user", () => ({
  resolveEffectiveSession: (...args: unknown[]) =>
    mockResolveEffectiveSession(...args),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    brandTeamMember: {
      findMany: (...args: unknown[]) => mockTeamMemberFindMany(...args),
    },
    editorAssignment: {
      findMany: (...args: unknown[]) => mockAssignmentFindMany(...args),
    },
  },
}));

import {
  requireEditor,
  requireHeadEditor,
  resolveHeadEditorOrg,
} from "@/lib/editor/auth";

const EDITOR = "editor-1";
const ORG_A = "org-a";
const ORG_B = "org-b";
const PLATFORM = "org-platform";

/** Sign the acting editor in. */
function signedIn(userId: string = EDITOR) {
  mockGetServerSession.mockResolvedValue({ user: { id: userId } });
  mockResolveEffectiveSession.mockResolvedValue({
    session: { user: { id: userId } },
  });
}

/** A BrandTeamMember row shaped as requireEditor's select returns it. */
function seat(brandId: string, role = "EDITOR", isPlatformOrg = false) {
  return { brandId, role, brand: { isPlatformOrg } };
}

/**
 * The DB returns only rows matching the where-clause, so a faithful mock
 * answers the per-seat OR rather than hand-feeding rows the query would have
 * excluded. `rows` maps an org id to the creators genuinely assigned AND still
 * a member THERE; anything else is invisible to the real query.
 */
function assignmentsByOrg(rows: Record<string, string[]>) {
  mockAssignmentFindMany.mockImplementation(
    async (args: { where: { OR: { brandId: string; creator: unknown }[] } }) =>
      args.where.OR.flatMap((disjunct) =>
        (rows[disjunct.brandId] ?? []).map((creatorUserId) => ({
          creatorUserId,
        })),
      ),
  );
}

describe("requireEditor — SEATS CO-EXIST (multi-seat)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    signedIn();
    mockAssignmentFindMany.mockResolvedValue([]);
  });

  it("returns EVERY seat in brandIds — platform pool AND brand AND community", async () => {
    mockTeamMemberFindMany.mockResolvedValue([
      seat(PLATFORM, "EDITOR", true),
      seat(ORG_A),
      seat(ORG_B),
    ]);

    const result = await requireEditor();

    expect(result.error).toBeNull();
    expect(result.brandIds).toEqual([PLATFORM, ORG_A, ORG_B]);
  });

  it("REGRESSION: a platform-pool editor who gains a brand seat KEEPS their platform students", async () => {
    // The exact live bug. Under the old single-org rule the brand seat won and
    // the platform roster vanished; both must now be present.
    mockTeamMemberFindMany.mockResolvedValue([
      seat(PLATFORM, "EDITOR", true),
      seat(ORG_A),
    ]);
    assignmentsByOrg({
      [PLATFORM]: ["creator-platform-1", "creator-platform-2"],
      [ORG_A]: ["creator-a1"],
    });

    const result = await requireEditor();

    expect(result.creatorUserIds).toEqual([
      "creator-platform-1",
      "creator-platform-2",
      "creator-a1",
    ]);
  });

  it("de-duplicates a creator reachable through more than one seat", async () => {
    mockTeamMemberFindMany.mockResolvedValue([seat(ORG_A), seat(ORG_B)]);
    assignmentsByOrg({ [ORG_A]: ["shared"], [ORG_B]: ["shared"] });

    const result = await requireEditor();

    expect(result.creatorUserIds).toEqual(["shared"]);
  });

  it("collects seats deterministically (invitedAt asc, then id)", async () => {
    mockTeamMemberFindMany.mockResolvedValue([seat(ORG_A)]);
    await requireEditor();
    expect(mockTeamMemberFindMany.mock.calls[0][0].orderBy).toEqual([
      { invitedAt: "asc" },
      { id: "asc" },
    ]);
    expect(mockTeamMemberFindMany.mock.calls[0][0].where.role.in).toEqual(
      expect.arrayContaining(["EDITOR", "HEAD_EDITOR"]),
    );
  });
});

describe("requireEditor — the PRIMARY seat (org-management default only)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    signedIn();
    mockAssignmentFindMany.mockResolvedValue([]);
  });

  it("prefers a REAL org seat over the platform-pool seat, regardless of age", async () => {
    mockTeamMemberFindMany.mockResolvedValue([
      seat(PLATFORM, "EDITOR", true), // older
      seat(ORG_A), // newer, but a real org
    ]);

    const result = await requireEditor();

    expect(result.brandId).toBe(ORG_A);
    expect(result.hasOrgRelationship).toBe(true);
    // ...and the platform seat is still HELD, not displaced.
    expect(result.brandIds).toContain(PLATFORM);
  });

  it("falls back to the platform seat and reports hasOrgRelationship false", async () => {
    mockTeamMemberFindMany.mockResolvedValue([seat(PLATFORM, "EDITOR", true)]);

    const result = await requireEditor();

    expect(result.brandId).toBe(PLATFORM);
    expect(result.hasOrgRelationship).toBe(false);
  });

  it("among real org seats the OLDEST is primary", async () => {
    mockTeamMemberFindMany.mockResolvedValue([seat(ORG_A), seat(ORG_B)]);
    const result = await requireEditor();
    expect(result.brandId).toBe(ORG_A);
  });
});

describe("requireEditor — the assignment read is PER-SEAT DOUBLE-scoped", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    signedIn();
    mockAssignmentFindMany.mockResolvedValue([]);
  });

  it("emits one OR disjunct per seat, each pairing the SAME org on both halves", async () => {
    mockTeamMemberFindMany.mockResolvedValue([seat(ORG_A), seat(ORG_B)]);

    await requireEditor();

    const where = mockAssignmentFindMany.mock.calls[0][0].where;
    expect(where.editorUserId).toBe(EDITOR);
    expect(where.OR).toEqual([
      {
        brandId: ORG_A,
        creator: { creatorMemberships: { some: { brandId: ORG_A } } },
      },
      {
        brandId: ORG_B,
        creator: { creatorMemberships: { some: { brandId: ORG_B } } },
      },
    ]);
    // Every disjunct must name ONE org on BOTH halves. This is the assertion
    // that fails if anyone "simplifies" it to brandId: { in: brandIds }.
    for (const disjunct of where.OR) {
      expect(disjunct.creator.creatorMemberships.some.brandId).toBe(
        disjunct.brandId,
      );
    }
  });

  it("NEVER widens to a flat brandId: { in: [...] }", async () => {
    mockTeamMemberFindMany.mockResolvedValue([seat(ORG_A), seat(ORG_B)]);
    await requireEditor();
    const where = mockAssignmentFindMany.mock.calls[0][0].where;
    // A top-level brandId at all (scalar OR `in`) means the pairing is gone.
    expect(where.brandId).toBeUndefined();
  });

  it("TENANCY: a creator of an org the editor holds NO seat in never appears", async () => {
    mockTeamMemberFindMany.mockResolvedValue([seat(ORG_A)]);
    // ORG_B has creators, but the editor holds no ORG_B seat, so no disjunct
    // names ORG_B and the real query cannot return them.
    assignmentsByOrg({ [ORG_A]: ["creator-a1"], [ORG_B]: ["creator-b1"] });

    const result = await requireEditor();

    expect(result.creatorUserIds).toEqual(["creator-a1"]);
    expect(result.creatorUserIds).not.toContain("creator-b1");
    const orgs = mockAssignmentFindMany.mock.calls[0][0].where.OR.map(
      (d: { brandId: string }) => d.brandId,
    );
    expect(orgs).toEqual([ORG_A]);
  });

  it("TENANCY: losing a seat immediately removes that org's creators", async () => {
    // Same editor, same DB rows — only the seat set shrinks.
    assignmentsByOrg({ [ORG_A]: ["creator-a1"], [ORG_B]: ["creator-b1"] });

    mockTeamMemberFindMany.mockResolvedValue([seat(ORG_A), seat(ORG_B)]);
    expect((await requireEditor()).creatorUserIds).toEqual([
      "creator-a1",
      "creator-b1",
    ]);

    mockTeamMemberFindMany.mockResolvedValue([seat(ORG_A)]);
    expect((await requireEditor()).creatorUserIds).toEqual(["creator-a1"]);
  });

  it("requires the student to STILL be a member of the org the assignment names", async () => {
    mockTeamMemberFindMany.mockResolvedValue([seat(ORG_A)]);
    await requireEditor();
    const where = mockAssignmentFindMany.mock.calls[0][0].where;
    // A stale EditorAssignment for a creator who left the org cannot widen
    // creatorUserIds while this clause stands.
    expect(where.OR[0].creator).toEqual({
      creatorMemberships: { some: { brandId: ORG_A } },
    });
  });
});

describe("requireEditor — fails closed", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAssignmentFindMany.mockResolvedValue([]);
  });

  it("401s when unauthenticated", async () => {
    mockGetServerSession.mockResolvedValue(null);
    const result = await requireEditor();
    expect(result.error?.status).toBe(401);
    expect(result.brandId).toBeNull();
    expect(result.brandIds).toBeNull();
  });

  it("401s when the session carries no user id", async () => {
    mockGetServerSession.mockResolvedValue({ user: {} });
    mockResolveEffectiveSession.mockResolvedValue({ session: { user: {} } });
    const result = await requireEditor();
    expect(result.error?.status).toBe(401);
  });

  it("403s an authenticated user holding NO editor seat anywhere", async () => {
    signedIn();
    mockTeamMemberFindMany.mockResolvedValue([]);
    const result = await requireEditor();
    expect(result.error?.status).toBe(403);
    expect(result.creatorUserIds).toBeNull();
  });

  it("403s (never opens up) when the seat lookup throws", async () => {
    signedIn();
    mockTeamMemberFindMany.mockRejectedValue(new Error("db down"));
    const result = await requireEditor();
    expect(result.error?.status).toBe(403);
    expect(result.brandIds).toBeNull();
  });

  it("yields NO students (not all of them) when the assignment read throws", async () => {
    signedIn();
    mockTeamMemberFindMany.mockResolvedValue([seat(ORG_A)]);
    mockAssignmentFindMany.mockRejectedValue(new Error("db down"));
    const result = await requireEditor();
    expect(result.error).toBeNull();
    expect(result.creatorUserIds).toEqual([]);
  });
});

describe("requireHeadEditor + resolveHeadEditorOrg", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    signedIn();
    mockAssignmentFindMany.mockResolvedValue([]);
  });

  it("admits a HEAD_EDITOR seat", async () => {
    mockTeamMemberFindMany.mockResolvedValue([seat(ORG_A, "HEAD_EDITOR")]);
    const result = await requireHeadEditor();
    expect(result.error).toBeNull();
    expect(result.isHeadEditor).toBe(true);
    expect(result.headEditorBrandIds).toEqual([ORG_A]);
  });

  it("403s a plain EDITOR seat", async () => {
    mockTeamMemberFindMany.mockResolvedValue([seat(ORG_A, "EDITOR")]);
    const result = await requireHeadEditor();
    expect(result.error?.status).toBe(403);
  });

  it("REGRESSION: head editor of ORG_B who also holds a plain editor seat in ORG_A is admitted", async () => {
    // The primary seat is ORG_A (oldest real org) and is only role EDITOR, so
    // the old "primary seat's role" rule 403'd them out of routes their own nav
    // still offered. isHeadEditor is now "holds a HEAD_EDITOR seat anywhere".
    mockTeamMemberFindMany.mockResolvedValue([
      seat(ORG_A, "EDITOR"),
      seat(ORG_B, "HEAD_EDITOR"),
    ]);
    const result = await requireHeadEditor();
    expect(result.error).toBeNull();
    expect(result.brandId).toBe(ORG_A);
    // ...but they may only MANAGE the org they actually lead.
    expect(result.headEditorBrandIds).toEqual([ORG_B]);
  });

  it("propagates the 401 from an unauthenticated caller", async () => {
    mockGetServerSession.mockResolvedValue(null);
    const result = await requireHeadEditor();
    expect(result.error?.status).toBe(401);
  });

  it("resolveHeadEditorOrg allow-lists the requested org and never trusts it", () => {
    expect(resolveHeadEditorOrg([ORG_A, ORG_B], ORG_B)).toBe(ORG_B);
    // An org they hold no HEAD_EDITOR seat in is refused, not silently swapped.
    expect(resolveHeadEditorOrg([ORG_A], ORG_B)).toBeNull();
    expect(resolveHeadEditorOrg([ORG_A], "org-they-never-heard-of")).toBeNull();
    // Absent -> the oldest head-editor seat, so single-org callers are unchanged.
    expect(resolveHeadEditorOrg([ORG_A, ORG_B], null)).toBe(ORG_A);
    expect(resolveHeadEditorOrg([], null)).toBeNull();
  });
});
