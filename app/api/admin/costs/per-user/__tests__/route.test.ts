/**
 * GET /api/admin/costs/per-user — fresh-DB adminRole auth, strict month
 * validation, Cache-Control, and BigInt-safe JSON response. The aggregator
 * (`getCostsPerUser`) is mocked here — this file's job is the HTTP boundary
 * (auth/validation/headers/serialization), not the aggregation math (see
 * lib/admin/__tests__/costs-per-user.test.ts for that).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  prisma: { user: { findUnique: vi.fn() } },
  getServerSession: vi.fn(),
  getCostsPerUser: vi.fn(),
  isValidMonthParam: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/admin/costs-per-user", () => ({
  getCostsPerUser: (...a: unknown[]) => mocks.getCostsPerUser(...a),
  isValidMonthParam: (...a: unknown[]) => mocks.isValidMonthParam(...a),
}));

import { GET } from "@/app/api/admin/costs/per-user/route";

const EMPTY_RESULT = {
  month: "2026-07",
  coverageStartsAt: "2026-07-17",
  rows: [],
  page: 1,
  limit: 20,
  totalUsers: 0,
  unallocatedCents: 5000,
  byCategory: { usageCents: 0, storageCents: 0, pfmCents: 0 },
  totalsCents: 0,
  tierAverages: {},
};

function req(qs = ""): NextRequest {
  return new NextRequest(`http://localhost/api/admin/costs/per-user${qs}`);
}

beforeEach(() => {
  mocks.prisma.user.findUnique.mockReset();
  mocks.getServerSession.mockReset();
  mocks.getCostsPerUser.mockReset().mockResolvedValue(EMPTY_RESULT);
  mocks.isValidMonthParam.mockReset().mockReturnValue(true);
});

describe("GET /api/admin/costs/per-user — auth", () => {
  it("no session -> 401, never queries the aggregator", async () => {
    mocks.getServerSession.mockResolvedValueOnce(null);
    const res = await GET(req());
    expect(res.status).toBe(401);
    expect(mocks.getCostsPerUser).not.toHaveBeenCalled();
    expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("session for a non-admin user -> 403, never queries the aggregator", async () => {
    mocks.getServerSession.mockResolvedValueOnce({ user: { id: "u-1" } });
    mocks.prisma.user.findUnique.mockResolvedValueOnce({ adminRole: "USER" });
    const res = await GET(req());
    expect(res.status).toBe(403);
    expect(mocks.getCostsPerUser).not.toHaveBeenCalled();
  });

  it("STALE session claim: the JWT/session carries no adminRole info at all — the route MUST re-query the DB, not trust the session shape", async () => {
    // A session object with only {id} (no adminRole claim baked in) proves
    // the route can't be reading admin status off the session — it has
    // nowhere to read it FROM except the fresh DB call.
    mocks.getServerSession.mockResolvedValueOnce({ user: { id: "u-demoted" } });
    mocks.prisma.user.findUnique.mockResolvedValueOnce({ adminRole: "USER" });
    const res = await GET(req());
    expect(res.status).toBe(403);
    // The route now goes through `requireAdmin("page:costs")` instead of its
    // own hand-rolled adminRole check (owner 2026-08-27: admin pages need
    // per-page permissions), so the SAME fresh read also selects the grant
    // column. The property under test — it re-queries the DB rather than
    // trusting the session — is unchanged.
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: "u-demoted" },
      select: { adminRole: true, adminCapabilities: true },
    });
  });

  it("a deleted/missing user row (findUnique resolves null) -> 403, not a crash", async () => {
    mocks.getServerSession.mockResolvedValueOnce({ user: { id: "u-ghost" } });
    mocks.prisma.user.findUnique.mockResolvedValueOnce(null);
    const res = await GET(req());
    expect(res.status).toBe(403);
  });

  it("a real admin -> 200, aggregator is queried", async () => {
    mocks.getServerSession.mockResolvedValueOnce({ user: { id: "admin-1" } });
    mocks.prisma.user.findUnique.mockResolvedValueOnce({ adminRole: "ADMIN" });
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(mocks.getCostsPerUser).toHaveBeenCalledTimes(1);
  });
});

describe("GET /api/admin/costs/per-user — month validation", () => {
  beforeEach(() => {
    mocks.getServerSession.mockResolvedValue({ user: { id: "admin-1" } });
    mocks.prisma.user.findUnique.mockResolvedValue({ adminRole: "ADMIN" });
  });

  it("malformed month -> 400, never calls the aggregator", async () => {
    mocks.isValidMonthParam.mockReturnValueOnce(false);
    const res = await GET(req("?month=not-a-month"));
    expect(res.status).toBe(400);
    expect(mocks.getCostsPerUser).not.toHaveBeenCalled();
  });

  it("no month param -> defaults to the current month and still succeeds (does not 400)", async () => {
    const res = await GET(req());
    expect(res.status).toBe(200);
    const [opts] = mocks.getCostsPerUser.mock.calls[0];
    expect(opts.month).toMatch(/^\d{4}-\d{2}$/);
  });

  it("a syntactically valid but historically-unknown month resolves EMPTY (200), not 500", async () => {
    mocks.getCostsPerUser.mockResolvedValueOnce({ ...EMPTY_RESULT, month: "2019-01" });
    const res = await GET(req("?month=2019-01"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.rows).toEqual([]);
  });
});

describe("GET /api/admin/costs/per-user — pagination params", () => {
  beforeEach(() => {
    mocks.getServerSession.mockResolvedValue({ user: { id: "admin-1" } });
    mocks.prisma.user.findUnique.mockResolvedValue({ adminRole: "ADMIN" });
  });

  it("clamps a negative/zero page to 1", async () => {
    await GET(req("?page=-5"));
    expect(mocks.getCostsPerUser.mock.calls[0][0].page).toBe(1);
  });

  it("clamps a non-numeric page to 1 (never NaN into the aggregator)", async () => {
    await GET(req("?page=banana"));
    expect(mocks.getCostsPerUser.mock.calls[0][0].page).toBe(1);
  });

  it("clamps a limit above MAX_LIMIT (50) down to 50", async () => {
    await GET(req("?limit=99999"));
    expect(mocks.getCostsPerUser.mock.calls[0][0].limit).toBe(50);
  });

  it("clamps a zero/negative limit up to at least 1", async () => {
    await GET(req("?limit=0"));
    expect(mocks.getCostsPerUser.mock.calls[0][0].limit).toBeGreaterThanOrEqual(1);
  });
});

describe("GET /api/admin/costs/per-user — sort params", () => {
  beforeEach(() => {
    mocks.getServerSession.mockResolvedValue({ user: { id: "admin-1" } });
    mocks.prisma.user.findUnique.mockResolvedValue({ adminRole: "ADMIN" });
  });

  it("passes an allow-listed sort key and direction through to the aggregator", async () => {
    const res = await GET(req("?sort=community&dir=asc"));
    expect(res.status).toBe(200);
    const [opts] = mocks.getCostsPerUser.mock.calls[0];
    expect(opts.sortKey).toBe("community");
    expect(opts.sortDir).toBe("asc");
  });

  it("accepts the brand key (community and brand are separate axes)", async () => {
    await GET(req("?sort=brand&dir=asc"));
    expect(mocks.getCostsPerUser.mock.calls[0][0].sortKey).toBe("brand");
  });

  it("REJECTS an unknown sort key with 400 — never silently defaults, never reaches the aggregator", async () => {
    const res = await GET(req("?sort=estCostCents"));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid sort key" });
    expect(mocks.getCostsPerUser).not.toHaveBeenCalled();
  });

  it("REJECTS an injection-shaped sort key with 400 rather than passing the raw string on", async () => {
    const res = await GET(req(`?sort=${encodeURIComponent("cost; DROP TABLE users; --")}`));
    expect(res.status).toBe(400);
    expect(mocks.getCostsPerUser).not.toHaveBeenCalled();
  });

  it("REJECTS an unknown sort direction with 400", async () => {
    const res = await GET(req("?sort=cost&dir=sideways"));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid sort direction" });
    expect(mocks.getCostsPerUser).not.toHaveBeenCalled();
  });

  it("no sort params -> the aggregator gets the documented default (cost, desc)", async () => {
    await GET(req());
    const [opts] = mocks.getCostsPerUser.mock.calls[0];
    expect(opts.sortKey).toBe("cost");
    expect(opts.sortDir).toBe("desc");
  });
});

describe("GET /api/admin/costs/per-user — org filters", () => {
  beforeEach(() => {
    mocks.getServerSession.mockResolvedValue({ user: { id: "admin-1" } });
    mocks.prisma.user.findUnique.mockResolvedValue({ adminRole: "ADMIN" });
  });

  it("passes community and brand names through to the aggregator", async () => {
    await GET(req("?community=Apex%20Creators&brand=Lumen%20Skincare"));
    const [opts] = mocks.getCostsPerUser.mock.calls[0];
    expect(opts.community).toBe("Apex Creators");
    expect(opts.brand).toBe("Lumen Skincare");
  });

  it("absent filters are null, meaning 'no filter'", async () => {
    await GET(req());
    const [opts] = mocks.getCostsPerUser.mock.calls[0];
    expect(opts.community).toBeNull();
    expect(opts.brand).toBeNull();
  });

  it("an unknown/garbage org name is NOT a 400 — it is matched in memory and simply finds nothing", async () => {
    const res = await GET(req(`?community=${encodeURIComponent("'; DROP TABLE users; --")}`));
    expect(res.status).toBe(200);
    expect(mocks.getCostsPerUser.mock.calls[0][0].community).toBe("'; DROP TABLE users; --");
  });
});

describe("GET /api/admin/costs/per-user — response contract", () => {
  beforeEach(() => {
    mocks.getServerSession.mockResolvedValue({ user: { id: "admin-1" } });
    mocks.prisma.user.findUnique.mockResolvedValue({ adminRole: "ADMIN" });
  });

  it("sets Cache-Control: private, no-store (never a shared cache for per-user financial data)", async () => {
    const res = await GET(req());
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("a BigInt-as-string payload from the aggregator never throws NextResponse.json (response.json never throws)", async () => {
    mocks.getCostsPerUser.mockResolvedValueOnce({
      ...EMPTY_RESULT,
      rows: [
        {
          userId: "u-1",
          name: "Big",
          email: "big@x.com",
          currentTier: "PRO",
          posts: { qty: 1, quality: "derived-retained-data" },
          storage: { bytes: "9007199254740993", quality: "snapshot-estimate" },
          usage: [
            { provider: "openai", operation: "chat", model: "gpt-4o-mini", unit: "input_token", quantity: "9007199254740993", quality: "metered" },
          ],
          estCostCents: 100,
          currentMrrCents: 6900,
          marginCents: 6800,
        },
      ],
    });
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.rows[0].storage.bytes).toBe("9007199254740993");
    expect(typeof body.rows[0].usage[0].quantity).toBe("string");
  });
});
