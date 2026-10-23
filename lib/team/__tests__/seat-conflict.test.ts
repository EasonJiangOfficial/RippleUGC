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
  /** The Ripple platform org — the general editor pool's home. */
  isPlatformOrg?: boolean;
}

const state = vi.hoisted(() => ({ rows: [] as Row[] }));

const findFirst = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: { brandTeamMember: { findFirst } },
}));

import {
  findCrossOrgConfinedSeat,
  findCrossOrgConfinedSeatTx,
  isConfinedStaffRole,
  preserveCreatorAccess,
  CONFINED_STAFF_ROLES,
  CROSS_ORG_STAFF_ERROR,
} from "@/lib/team/seat-conflict";
// The mocked singleton (its type is still PrismaClient, so it stands in for a
// Prisma.TransactionClient without a cast) — lets the tx variant be exercised
// against the SAME where-respecting findFirst fake.
import { prisma } from "@/lib/prisma";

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
        NOT?: {
          AND?: {
            brand?: { isPlatformOrg?: boolean };
            role?: { in?: string[] };
          }[];
        };
      };
    }) => {
      // The platform-pool exemption, applied FOR REAL rather than ignored. A
      // fake that dropped this clause would let the "an Ultra VA is still
      // blocked" test pass no matter what the exempt role list said.
      const exempt = (r: Row): boolean => {
        const and = where.NOT?.AND;
        if (!and) return false;
        const wantPlatform = and.find((c) => c.brand !== undefined)?.brand
          ?.isPlatformOrg;
        const wantRoles = and.find((c) => c.role !== undefined)?.role?.in;
        if (wantPlatform === undefined || wantRoles === undefined) return false;
        return Boolean(r.isPlatformOrg) === wantPlatform && wantRoles.includes(r.role);
      };
      const hit = state.rows.find(
        (r) =>
          (where.userId === undefined || r.userId === where.userId) &&
          (where.role?.in === undefined || where.role.in.includes(r.role)) &&
          (where.brandId?.not === undefined || r.brandId !== where.brandId.not) &&
          !exempt(r),
      );
      return hit ? { role: hit.role } : null;
    },
  );
});

/**
 * ═══ THE PLATFORM-ORG POOL SEAT (owner, 2026-08-11) ═══════════════════════
 *
 * Every editor is in the general Ripple pool and may ALSO *"join a brand or
 * community if they want"* — additive, never a replacement. A pool editor's one
 * seat lives in the PLATFORM org, so without an exemption this guard would
 * refuse every brand and community invite an approved editor ever received.
 *
 * The exemption is narrowed to EDITOR roles, and these tests are what stop "VA"
 * being quietly added to that list later.
 */
describe("the platform-org pool seat", () => {
  it("does NOT block an editor from joining a brand or community", async () => {
    state.rows = [
      { userId: USER, brandId: "org-ripple", role: "EDITOR", isPlatformOrg: true },
    ];
    expect(await findCrossOrgConfinedSeat("org-B", USER, "EDITOR")).toBeNull();
  });

  it("…for HEAD_EDITOR too", async () => {
    state.rows = [
      {
        userId: USER,
        brandId: "org-ripple",
        role: "HEAD_EDITOR",
        isPlatformOrg: true,
      },
    ];
    expect(await findCrossOrgConfinedSeat("org-B", USER, "EDITOR")).toBeNull();
  });

  it("⛔ STILL blocks a platform VA seat — /va has no oldest-seat preference", async () => {
    // lib/va/auth.ts resolves the VA workspace by OLDEST seat with no platform
    // carve-out, so exempting this would hand a brand a VA who could never see
    // that brand's work — the exact silent failure the guard exists to refuse.
    state.rows = [
      { userId: USER, brandId: "org-ripple", role: "VA", isPlatformOrg: true },
    ];
    expect(await findCrossOrgConfinedSeat("org-B", USER, "EDITOR")).toBe("VA");
  });

  it("⛔ STILL blocks a SECOND BRAND seat, exemption or not", async () => {
    // The target role is VA on purpose: `conflictingRolesFor` (production,
    // 2026-08) narrowed an EDITOR grant to conflict with VA seats only —
    // editor seats co-exist, which the tx case below pins. A VA grant is the
    // case where the platform-org exemption is actually load-bearing, and what
    // this case exists to prove is that the exemption swallows the PLATFORM
    // seat and NOT the real brand seat behind it.
    state.rows = [
      { userId: USER, brandId: "org-ripple", role: "EDITOR", isPlatformOrg: true },
      { userId: USER, brandId: "org-A", role: "EDITOR" },
    ];
    expect(await findCrossOrgConfinedSeat("org-B", USER, "VA")).toBe("EDITOR");
  });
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
    expect(await findCrossOrgConfinedSeat("org-B", USER, "VA")).toBe("VA");
  });

  it("SCOPED, not a blanket ban: a confined seat in THE SAME org is NOT a conflict", async () => {
    // The account's ONLY VA seat is in org-A; asking about org-A must return
    // null (the idempotent same-org case). If the guard dropped its
    // `brandId: { not }` scope this would wrongly report a conflict.
    state.rows = [{ userId: USER, brandId: "org-A", role: "VA" }];
    expect(await findCrossOrgConfinedSeat("org-A", USER, "VA")).toBeNull();
  });

  // ⚠️ BEHAVIOUR CHANGED 2026-08-18, DELIBERATELY. This block used to assert
  // that a cross-org EDITOR/HEAD_EDITOR seat WAS a conflict, on the stated
  // grounds that "editors resolve oldest-seat identically to VAs". That premise
  // is gone: requireEditor is multi-seat now (lib/editor/auth.ts) and returns
  // every seat, so a second editor seat no longer buries the first. Owner:
  // "Editors should be able to have a platform pool seat and a brand seat and
  // Community seat. It's not that any seat loses. They can co-exist."
  it.each(["EDITOR", "HEAD_EDITOR"] as const)(
    "ALLOWS a second %s seat in another org (seats co-exist)",
    async (role) => {
      state.rows = [{ userId: USER, brandId: "org-A", role }];
      expect(await findCrossOrgConfinedSeat("org-B", USER, role)).toBeNull();
    },
  );

  it.each(["EDITOR", "HEAD_EDITOR"] as const)(
    "still refuses a %s seat when the account already holds a cross-org VA seat",
    async (role) => {
      // resolveVaCreatorIds (lib/va/auth.ts) is STILL single-seat, and the /va
      // and /editor workspace confinements collide in middleware, so this pair
      // remains the silent trap the guard exists to prevent.
      state.rows = [{ userId: USER, brandId: "org-A", role: "VA" }];
      expect(await findCrossOrgConfinedSeat("org-B", USER, role)).toBe("VA");
    },
  );

  it.each(["EDITOR", "HEAD_EDITOR"] as const)(
    "still refuses a VA seat when the account already holds a cross-org %s seat",
    async (role) => {
      // Symmetric: granting VA conflicts with ANY confined seat elsewhere.
      state.rows = [{ userId: USER, brandId: "org-A", role }];
      expect(await findCrossOrgConfinedSeat("org-B", USER, "VA")).toBe(role);
    },
  );

  it("IGNORES a MANAGER seat in another org (managers are not confined)", async () => {
    state.rows = [{ userId: USER, brandId: "org-A", role: "MANAGER" }];
    expect(await findCrossOrgConfinedSeat("org-B", USER, "VA")).toBeNull();
  });

  it("ignores another USER's cross-org confined seat", async () => {
    state.rows = [{ userId: "someone-else", brandId: "org-A", role: "VA" }];
    expect(await findCrossOrgConfinedSeat("org-B", USER, "VA")).toBeNull();
  });

  it("returns null when the account holds no seats at all", async () => {
    state.rows = [];
    expect(await findCrossOrgConfinedSeat("org-B", USER, "VA")).toBeNull();
  });
});

describe("findCrossOrgConfinedSeatTx (in-transaction variant)", () => {
  it("applies the IDENTICAL predicate on the passed client — cross-org confined seat detected", async () => {
    state.rows = [{ userId: USER, brandId: "org-A", role: "HEAD_EDITOR" }];
    // Target role VA (the only caller of the tx variant is the VA-invite accept
    // route), so every confined seat elsewhere still conflicts.
    expect(await findCrossOrgConfinedSeatTx(prisma, "org-B", USER, "VA")).toBe(
      "HEAD_EDITOR",
    );
  });

  it("keeps the `brandId: { not }` scope: a SAME-org seat is not a conflict", async () => {
    state.rows = [{ userId: USER, brandId: "org-A", role: "VA" }];
    expect(
      await findCrossOrgConfinedSeatTx(prisma, "org-A", USER, "VA"),
    ).toBeNull();
  });

  it("keeps the role filter: a cross-org MANAGER seat is ignored", async () => {
    state.rows = [{ userId: USER, brandId: "org-A", role: "MANAGER" }];
    expect(
      await findCrossOrgConfinedSeatTx(prisma, "org-B", USER, "VA"),
    ).toBeNull();
  });

  it("granting VA looks for ALL confined roles", async () => {
    state.rows = [];
    await findCrossOrgConfinedSeatTx(prisma, "org-B", USER, "VA");
    expect(findFirst).toHaveBeenCalledWith({
      where: {
        userId: USER,
        role: { in: ["VA", "EDITOR", "HEAD_EDITOR"] },
        brandId: { not: "org-B" },
        // ⚠️ THE PLATFORM-ORG CARVE-OUT, AND ITS NARROWING TO EDITORS.
        //
        // Owner, 2026-08-11: every editor is in the general Ripple pool and may
        // ALSO join a brand or community. A pool editor's seat lives in the
        // PLATFORM org, so without this every approved editor would be refused
        // every org invite — the guard would block the exact thing the owner
        // asked for.
        //
        // ⛔ VA IS ABSENT FROM THE EXEMPT ROLE LIST ON PURPOSE. lib/va/auth.ts
        // resolves the VA workspace by OLDEST seat with no platform preference,
        // so exempting a platform VA seat would let an Ultra VA take a brand VA
        // seat whose work they could never see. Asserting the exempt list here
        // is what stops "VA" being quietly added to it later.
        NOT: {
          AND: [
            { brand: { isPlatformOrg: true } },
            { role: { in: ["EDITOR", "HEAD_EDITOR"] } },
          ],
        },
      },
      select: { role: true },
    });
  });

  it("granting an EDITOR seat looks for a VA seat ONLY (editor seats co-exist)", async () => {
    state.rows = [];
    await findCrossOrgConfinedSeatTx(prisma, "org-B", USER, "EDITOR");
    expect(findFirst).toHaveBeenCalledWith({
      where: {
        userId: USER,
        role: { in: ["VA"] },
        brandId: { not: "org-B" },
        // Production's platform-org pool carve-out (2026-08-11): a platform-org
        // EDITOR/HEAD_EDITOR seat is the general pool, not "another Ripple
        // team", so it must not block a brand or community invite.
        NOT: {
          AND: [
            { brand: { isPlatformOrg: true } },
            { role: { in: ["EDITOR", "HEAD_EDITOR"] } },
          ],
        },
      },
      select: { role: true },
    });
  });
});

/**
 * H9 — an existing creator who takes a staff seat must NOT lose their account.
 *
 * middleware.ts confines a VA/editor seat to /va|/editor unless
 * `isCreatorEnabled` is set, so the flag written HERE is the only thing keeping
 * an ordinary creator's dashboard, posts, campaigns, finances, billing and
 * settings reachable after an org adds them by email. The account-role scoping
 * is equally load-bearing in the other direction: flipping the flag for a BRAND
 * owner would hand them creator capability they never opted into
 * (lib/creator/capability.ts).
 *
 * Takes an explicit client, so these use a local spy pair rather than the
 * module's mocked singleton.
 */
describe("preserveCreatorAccess — H9 staff-seat creator preservation", () => {
  function fakeClient(
    user: { role: string; isCreatorEnabled: boolean } | null,
  ) {
    const findUnique = vi.fn(async () => user);
    const update = vi.fn(async () => ({}));
    const client = { user: { findUnique, update } };
    return {
      findUnique,
      update,
      client: client as unknown as Parameters<typeof preserveCreatorAccess>[0],
    };
  }

  const creator = { role: "CREATOR", isCreatorEnabled: false };

  it.each(CONFINED_STAFF_ROLES)(
    "sets isCreatorEnabled when a CREATOR takes a %s seat",
    async (role) => {
      // ── Self-mutation sentinel: drop the update and this MUST fail. ──
      const { update, client } = fakeClient(creator);
      await preserveCreatorAccess(client, USER, role);
      expect(update).toHaveBeenCalledWith({
        where: { id: USER },
        data: { isCreatorEnabled: true },
      });
    },
  );

  it("does NOTHING for a MANAGER seat — managers are not workspace-confined", async () => {
    const { findUnique, update, client } = fakeClient(creator);
    await preserveCreatorAccess(client, USER, "MANAGER");
    expect(findUnique).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("does NOT flip the flag for a BRAND org owner (that flag is their creator OPT-IN)", async () => {
    const { update, client } = fakeClient({
      role: "BRAND",
      isCreatorEnabled: false,
    });
    await preserveCreatorAccess(client, USER, "EDITOR");
    expect(update).not.toHaveBeenCalled();
  });

  it("does NOT flip the flag for a dedicated VA account (never creator-capable)", async () => {
    const { update, client } = fakeClient({
      role: "VA",
      isCreatorEnabled: false,
    });
    await preserveCreatorAccess(client, USER, "VA");
    expect(update).not.toHaveBeenCalled();
  });

  it("is idempotent — no write when the flag is already set", async () => {
    const { update, client } = fakeClient({
      role: "CREATOR",
      isCreatorEnabled: true,
    });
    await preserveCreatorAccess(client, USER, "EDITOR");
    expect(update).not.toHaveBeenCalled();
  });

  it("no-ops (does not throw) when the user row has vanished", async () => {
    const { update, client } = fakeClient(null);
    await expect(
      preserveCreatorAccess(client, USER, "EDITOR"),
    ).resolves.toBeUndefined();
    expect(update).not.toHaveBeenCalled();
  });
});
