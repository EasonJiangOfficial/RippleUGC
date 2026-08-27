/**
 * `requireEditor` — A REAL ORG SEAT BEATS THE RIPPLE PLATFORM POOL SEAT.
 *
 * Owner, 2026-08-11: every editor is in the general Ripple pool and may ALSO
 * *"join a brand or community if they want"* — additive, never a replacement.
 *
 * ═══ WHY THIS IS NOT COSMETIC ═════════════════════════════════════════════
 * A pool editor's one seat lives in the PLATFORM org. When they later join a
 * brand or community they hold TWO seats, and the plain oldest-seat rule this
 * guard used would resolve the PLATFORM one forever — so the org that just
 * seated them would have an editor who could never see that org's assigned
 * students, and the seat would be silently burned. That is precisely the
 * failure lib/team/seat-conflict.ts refuses to create, and this preference is
 * the other half of making its platform-org carve-out safe.
 *
 * The `brandTeamMember.findMany` mock is WHERE-RESPECTING over a small
 * in-memory table, so the preference is exercised as a query rather than
 * asserted as a call shape.
 *
 * ⚠️ MOCK REPAIR (v2/catchup). This stubbed `findFirst`, because `requireEditor`
 * used to run TWO ordered `findFirst` queries (real org first, then any seat).
 * It now runs ONE `findMany` over EVERY seat — the multi-seat resolution that
 * fills `brandIds` / `headEditorBrandIds` and the per-seat student union — and
 * picks the primary in memory with the same rule. The preference under test is
 * unchanged; only the delegate the guard calls is. The fixtures below are
 * untouched.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

interface Seat {
  userId: string;
  brandId: string;
  role: string;
  invitedAt: Date;
  isPlatformOrg: boolean;
}

const state = vi.hoisted(() => ({ seats: [] as Seat[] }));
const seatFindMany = vi.hoisted(() => vi.fn());

vi.mock("next-auth", () => ({
  getServerSession: vi.fn(async () => ({ user: { id: "ed-1" } })),
}));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/admin/effective-user", () => ({
  resolveEffectiveSession: vi.fn(async (s: unknown) => ({ session: s })),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    brandTeamMember: { findMany: seatFindMany },
    // No assignments in these fixtures — the acting ORG is what is under test.
    editorAssignment: { findMany: vi.fn(async () => []) },
    // The onboarding gate reads this. No profile row = "seated by TeamInvite
    // before the table existed", which is every editor working today and is
    // never blocked. See `editorOnboardingBlocks`.
    editorProfile: { findUnique: vi.fn(async () => null) },
    user: { findUnique: vi.fn(async () => null) },
  },
}));

import { requireEditor } from "@/lib/editor/auth";

const PLATFORM = "org-ripple";
const BRAND = "org-brand";

beforeEach(() => {
  vi.clearAllMocks();
  state.seats = [];
  seatFindMany.mockImplementation(
    async ({
      where,
    }: {
      where: {
        userId?: string;
        role?: { in?: string[] };
        brandId?: string;
      };
    }) =>
      state.seats
        .filter(
          (s) =>
            (where.userId === undefined || s.userId === where.userId) &&
            (where.role?.in === undefined || where.role.in.includes(s.role)) &&
            // The "View as" seat fence. Absent for a real editor's own
            // resolution — honoured, not ignored, when it is set.
            (where.brandId === undefined || s.brandId === where.brandId),
        )
        // `orderBy: [{ invitedAt: "asc" }, { id: "asc" }]` — OLDEST FIRST is
        // what makes the platform-vs-real-org preference meaningful rather
        // than incidental.
        .sort((a, b) => a.invitedAt.getTime() - b.invitedAt.getTime())
        .map((s) => ({
          brandId: s.brandId,
          role: s.role,
          brand: { isPlatformOrg: s.isPlatformOrg },
        })),
  );
});

describe("requireEditor resolves the acting org", () => {
  it("prefers the BRAND seat even when the PLATFORM seat is older", async () => {
    state.seats = [
      {
        userId: "ed-1",
        brandId: PLATFORM,
        role: "EDITOR",
        // Older by a year. Under a plain oldest-seat rule this wins, and the
        // brand's work becomes invisible.
        invitedAt: new Date("2025-01-01"),
        isPlatformOrg: true,
      },
      {
        userId: "ed-1",
        brandId: BRAND,
        role: "EDITOR",
        invitedAt: new Date("2026-08-11"),
        isPlatformOrg: false,
      },
    ];

    const result = await requireEditor();
    expect(result.error).toBeNull();
    expect(result.brandId).toBe(BRAND);
    // The shared "belongs to a brand/community" predicate — true for a real
    // org seat, the gate every UI surface (dashboard card, nav, overview
    // tile) reads via the API routes.
    expect(result.hasOrgRelationship).toBe(true);
  });

  it("falls back to the PLATFORM seat for a pool-only editor", async () => {
    state.seats = [
      {
        userId: "ed-1",
        brandId: PLATFORM,
        role: "EDITOR",
        invitedAt: new Date("2026-08-11"),
        isPlatformOrg: true,
      },
    ];

    const result = await requireEditor();
    expect(result.error).toBeNull();
    expect(result.brandId).toBe(PLATFORM);
    // A pool-only editor's floor seat is the platform org, NOT a real
    // brand/community relationship — this is the exact case the owner's bug
    // report describes ("this shouldnt show up unless the editor is apart
    // of a community or brand").
    expect(result.hasOrgRelationship).toBe(false);
  });

  it("keeps the OLDEST-seat rule among real org seats (unchanged behaviour)", async () => {
    state.seats = [
      {
        userId: "ed-1",
        brandId: "org-old",
        role: "HEAD_EDITOR",
        invitedAt: new Date("2025-06-01"),
        isPlatformOrg: false,
      },
      {
        userId: "ed-1",
        brandId: "org-new",
        role: "EDITOR",
        invitedAt: new Date("2026-06-01"),
        isPlatformOrg: false,
      },
    ];

    const result = await requireEditor();
    expect(result.brandId).toBe("org-old");
    expect(result.isHeadEditor).toBe(true);
  });

  it("still 403s an account with no editor seat at all", async () => {
    state.seats = [];
    const result = await requireEditor();
    expect(result.error).not.toBeNull();
    expect(result.brandId).toBeNull();
    expect(result.hasOrgRelationship).toBeNull();
  });
});
