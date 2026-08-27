/**
 * LEGACY CAPABILITY STRINGS KEEP WORKING, WITH NO DATA MIGRATION.
 *
 * `User.adminCapabilities` already held `BOOSTED_CAMPAIGNS` / `SOCIAL_ACCOUNTS`
 * / `PARTNER_CALLS`, and already-issued JWTs still carry them. The surface
 * registry expands them at READ time rather than rewriting any row, so there is
 * no migration to go wrong and no partner who silently loses access.
 *
 * ⚠️ ONE NAMED, ACCEPTED DELTA, asserted below: `SOCIAL_ACCOUNTS` alone now
 * also unlocks the boosted-deal LIST (`GET /api/admin/campaigns/boosted`),
 * because the Boosted Accounts tab cannot render without it. It is a read-only
 * list of deal ids for someone who can already attach accounts to them.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const getServerSessionMock = vi.fn();
const findUniqueMock = vi.fn();

vi.mock("next-auth", () => ({
  getServerSession: (...a: unknown[]) => getServerSessionMock(...a),
}));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/prisma", () => ({
  prisma: { user: { findUnique: (...a: unknown[]) => findUniqueMock(...a) } },
}));

import { requireAdmin } from "@/lib/admin-auth";
import { ADMIN_CAPABILITIES, PARTNER_ADMIN_CAPABILITIES } from "@/lib/admin/capabilities";
import {
  LEGACY_CAPABILITY_ALIASES,
  PARTNER_PRESET,
  sanitizeGrants,
  type AdminGrant,
} from "@/lib/admin/surfaces";

beforeEach(() => {
  vi.clearAllMocks();
  findUniqueMock.mockResolvedValue(null);
});

function scopedHolding(held: string[]) {
  getServerSessionMock.mockResolvedValue({ user: { id: "p1", adminRole: "USER" } });
  findUniqueMock.mockResolvedValue({ adminRole: "USER", adminCapabilities: held });
}

describe("the three legacy strings are still exported, byte-identical", () => {
  it("nobody renamed them", () => {
    expect([...ADMIN_CAPABILITIES]).toEqual([
      "BOOSTED_CAMPAIGNS",
      "SOCIAL_ACCOUNTS",
      "PARTNER_CALLS",
    ]);
  });
});

describe("each legacy string expands to its documented grants", () => {
  const table: [string, AdminGrant[]][] = [
    ["BOOSTED_CAMPAIGNS", ["page:boosted-accounts", "boosted-accounts.unboost"]],
    ["SOCIAL_ACCOUNTS", ["page:boosted-accounts", "boosted-accounts.attach"]],
    ["PARTNER_CALLS", ["page:partner-calls"]],
  ];

  it.each(table)("%s", (cap, expected) => {
    expect(sanitizeGrants([cap]).slice().sort()).toEqual([...expected].sort());
    expect([...LEGACY_CAPABILITY_ALIASES[cap as never]].sort()).toEqual(
      [...expected].sort(),
    );
  });

  it("the old PARTNER preset expands to exactly the new PARTNER preset", () => {
    expect(sanitizeGrants([...PARTNER_ADMIN_CAPABILITIES]).slice().sort()).toEqual(
      [...PARTNER_PRESET].sort(),
    );
  });
});

describe("a legacy-only stored row still unlocks its old routes", () => {
  it("PARTNER_CALLS still marks partner calls", async () => {
    scopedHolding(["PARTNER_CALLS"]);
    expect((await requireAdmin("page:partner-calls")).error).toBeNull();
  });

  it("BOOSTED_CAMPAIGNS still keeps the un-boost escape hatch", async () => {
    scopedHolding(["BOOSTED_CAMPAIGNS"]);
    expect((await requireAdmin("boosted-accounts.unboost")).error).toBeNull();
  });

  it("SOCIAL_ACCOUNTS still attaches accounts", async () => {
    scopedHolding(["SOCIAL_ACCOUNTS"]);
    expect((await requireAdmin("boosted-accounts.attach")).error).toBeNull();
  });

  it("but neither boosted string reaches anything else", async () => {
    scopedHolding(["BOOSTED_CAMPAIGNS", "SOCIAL_ACCOUNTS"]);
    for (const g of [
      "page:escrow",
      "escrow.adjust",
      "page:invoices",
      "manage.credits",
      "settings.payouts",
      "page:partner-calls",
    ] as AdminGrant[]) {
      expect((await requireAdmin(g)).error?.status, g).toBe(403);
    }
  });

  it("SOCIAL_ACCOUNTS alone now also reads the boosted DEAL LIST — the one accepted delta", async () => {
    scopedHolding(["SOCIAL_ACCOUNTS"]);
    expect((await requireAdmin("page:boosted-accounts")).error).toBeNull();
    // …and it still cannot take a deal OFF the rail.
    expect((await requireAdmin("boosted-accounts.unboost")).error?.status).toBe(403);
  });
});
