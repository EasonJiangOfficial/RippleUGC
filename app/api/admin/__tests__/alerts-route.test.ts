/**
 * Tests for GET /api/admin/alerts.
 *
 * Focus is the #15 multi-select source filter contract:
 *   - `?source=worker/foo,worker/bar` → Prisma `where.source = { in: [...] }`
 *   - missing `source` → no source filter (returns all)
 *   - empty `source` → no source filter (returns all)
 *   - single value (no comma) → still works ({ in: ["worker/foo"] })
 *   - whitespace in items is trimmed
 *
 * Auth is mocked to pass; we don't need to re-test requireAdmin here.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ─── Auth mock ──────────────────────────────────────────────────────────────
const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));

// ─── Prisma mock ────────────────────────────────────────────────────────────
const findManyMock = vi.hoisted(() => vi.fn());
const countMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    systemAlert: {
      findMany: (...args: unknown[]) => findManyMock(...args),
      count: (...args: unknown[]) => countMock(...args),
    },
  },
}));

// Import AFTER mocks so the route picks them up.
import { GET } from "@/app/api/admin/alerts/route";

function makeReq(query = ""): NextRequest {
  return new NextRequest(`http://localhost/api/admin/alerts${query}`, {
    method: "GET",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "u-admin", error: null });
  findManyMock.mockResolvedValue([]);
  countMock.mockResolvedValue(0);
});

describe("GET /api/admin/alerts — source filter (#15)", () => {
  it("parses ?source=worker/foo,worker/bar → where.source IN [those]", async () => {
    const res = await GET(makeReq("?source=worker/foo,worker/bar"));
    expect(res.status).toBe(200);

    expect(findManyMock).toHaveBeenCalledTimes(1);
    const args = findManyMock.mock.calls[0][0] as { where: { source?: unknown } };
    expect(args.where.source).toEqual({ in: ["worker/foo", "worker/bar"] });
  });

  it("missing ?source → no source filter applied (returns all sources)", async () => {
    await GET(makeReq("?state=all"));
    const args = findManyMock.mock.calls[0][0] as { where: { source?: unknown } };
    expect(args.where.source).toBeUndefined();
  });

  it("empty ?source= → no source filter applied (returns all)", async () => {
    await GET(makeReq("?source=&state=all"));
    const args = findManyMock.mock.calls[0][0] as { where: { source?: unknown } };
    expect(args.where.source).toBeUndefined();
  });

  it("single value (no comma) is backwards-compatible → IN with one element", async () => {
    await GET(makeReq("?source=worker/publish-post"));
    const args = findManyMock.mock.calls[0][0] as { where: { source?: unknown } };
    expect(args.where.source).toEqual({ in: ["worker/publish-post"] });
  });

  it("trims whitespace and ignores empty items between commas", async () => {
    await GET(makeReq("?source= worker/foo , ,worker/bar "));
    const args = findManyMock.mock.calls[0][0] as { where: { source?: unknown } };
    expect(args.where.source).toEqual({ in: ["worker/foo", "worker/bar"] });
  });

  it("returns 401/403 when caller is not admin (delegates to requireAdmin)", async () => {
    const forbidden = new Response(JSON.stringify({ error: "Forbidden" }), {
      status: 403,
    });
    requireAdminMock.mockResolvedValueOnce({ userId: null, error: forbidden });
    const res = await GET(makeReq("?source=worker/foo"));
    expect(res.status).toBe(403);
    expect(findManyMock).not.toHaveBeenCalled();
  });
});

describe("GET /api/admin/alerts — response envelope", () => {
  it("returns { rows, total, limit, offset }", async () => {
    findManyMock.mockResolvedValueOnce([
      { id: "a", source: "worker/foo", severity: "ERROR" },
    ]);
    countMock.mockResolvedValueOnce(1);

    const res = await GET(makeReq("?source=worker/foo"));
    const body = (await res.json()) as {
      rows: unknown[];
      total: number;
      limit: number;
      offset: number;
    };

    expect(body.rows.length).toBe(1);
    expect(body.total).toBe(1);
    expect(body.limit).toBe(50);
    expect(body.offset).toBe(0);
  });
});
