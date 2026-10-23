/**
 * GET /api/admin/campaigns — ungrouped campaigns' `accounts` count (R2 residual
 * bug from #838's connect-family cleanup).
 *
 * #838 fixed the campaign-detail GET's `connectedAccounts` to exclude
 * soft-disconnected rows, but this admin listing's `_count.connectedAccounts`
 * was untouched — a disconnected account still inflated the "accounts" column
 * the admin fuzzy-merge chooser shows for each ungrouped campaign.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => requireAdminMock(...a),
  /**
   * Owner 2026-08-27 ("pages as a higher level thing"): a shared admin route
   * now asks for ANY of several grants, and the settings handler resolves the
   * caller's grants once to decide which FIELDS it may write. Both route
   * through the same pass/fail decision this file already makes, so every
   * assertion below is unchanged — this is mock plumbing, not a relaxation.
   * `callerAdminGrants` → null means "full admin", i.e. nothing is stripped.
   */
  requireAdminAny: (...a: unknown[]) => requireAdminMock(...a),
  callerAdminGrants: async () => null,
}));

const mockPrisma = vi.hoisted(() => ({
  campaign: {
    findMany: vi.fn(),
  },
  user: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET } from "../route";

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ error: null });
  mockPrisma.user.findMany.mockResolvedValue([]);
});

describe("GET /api/admin/campaigns — ungrouped accounts count", () => {
  it("counts connectedAccounts scoped to disconnectedAt: null (excludes soft-disconnected rows)", async () => {
    // brandLinked query (masters) → empty; ungrouped query → one campaign
    // whose live-scoped count reflects only its 1 still-connected account
    // (a 2nd account exists but is soft-disconnected — the DB-level `where`
    // on the _count select is what excludes it; this mock simply proves the
    // ROUTE requests that filtered count rather than a raw unfiltered one).
    mockPrisma.campaign.findMany.mockImplementation(async (args: unknown) => {
      const a = args as {
        select?: { _count?: { select?: { connectedAccounts?: unknown } } };
      };
      // Only the ungrouped-campaigns query selects `_count` — the masters
      // (brandLinked) query selects id/userId/brandId/name/etc. with no
      // `_count` at all. Use that to target the assertion at the right call
      // without over-fitting to the `where` clause shape.
      if (!a.select?._count) return [];
      // This IS the ungrouped query — assert the count is filtered.
      expect(a.select._count.select?.connectedAccounts).toEqual({
        where: { disconnectedAt: null },
      });
      return [
        {
          id: "camp-1",
          name: "Solo Campaign",
          color: "#111111",
          createdAt: new Date("2026-07-01T00:00:00Z"),
          user: { id: "u1", name: "Creator", email: "creator@example.com" },
          _count: { scheduledPosts: 4, connectedAccounts: 1 },
        },
      ];
    });

    const res = await GET();
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.ungrouped).toEqual([
      expect.objectContaining({ id: "camp-1", accounts: 1 }),
    ]);
  });

  it("rejects non-admins before any campaign query", async () => {
    requireAdminMock.mockResolvedValueOnce({
      error: new Response("Forbidden", { status: 403 }),
    });

    const res = await GET();

    expect(res.status).toBe(403);
    expect(mockPrisma.campaign.findMany).not.toHaveBeenCalled();
  });
});
