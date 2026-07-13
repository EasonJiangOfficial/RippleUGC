/**
 * Tests for POST /api/admin/brands — admin-only brand / community creation.
 *
 * Focus is the orgType contract introduced for the Community feature:
 *   - default / "BRAND" → user created with role=BRAND, orgType="BRAND"
 *   - "COMMUNITY"       → user created with role=BRAND, orgType="COMMUNITY"
 *   - unknown orgType   → 400, no user created
 *   - existing email    → 409
 *   - short password    → 400
 *   - missing fields    → 400
 *   - non-admin caller  → delegates to requireAdmin (403)
 *
 * Auth is mocked to pass; bcrypt is mocked so we don't hash for real.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ─── Auth mock ──────────────────────────────────────────────────────────────
const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));

// ─── Prisma mock ────────────────────────────────────────────────────────────
const findUniqueMock = vi.hoisted(() => vi.fn());
const createMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...args: unknown[]) => findUniqueMock(...args),
      create: (...args: unknown[]) => createMock(...args),
    },
  },
}));

// ─── bcrypt mock ────────────────────────────────────────────────────────────
vi.mock("bcryptjs", () => ({
  default: { hash: vi.fn(async () => "hashed-pw") },
}));

// Import AFTER mocks so the route picks them up.
import { POST } from "@/app/api/admin/brands/route";

function makeReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin/brands", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const validBrand = {
  email: "brand@example.com",
  password: "password123",
  brandName: "Acme Corp",
};

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "u-admin", error: null });
  findUniqueMock.mockResolvedValue(null); // email not taken
  // Echo back the created data so we can read orgType off the response.
  createMock.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: "new-id",
    email: data.email,
    brandName: data.brandName,
    orgType: data.orgType,
    createdAt: new Date("2026-01-01T00:00:00Z"),
  }));
});

describe("POST /api/admin/brands — orgType", () => {
  it("creates a normal BRAND when orgType is omitted (role=BRAND, orgType=BRAND)", async () => {
    const res = await POST(makeReq(validBrand), undefined);
    expect(res.status).toBe(201);

    expect(createMock).toHaveBeenCalledTimes(1);
    const { data } = createMock.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(data.role).toBe("BRAND");
    expect(data.orgType).toBe("BRAND");

    const body = (await res.json()) as { orgType: string };
    expect(body.orgType).toBe("BRAND");
  });

  it("creates a normal BRAND when orgType is explicitly 'BRAND'", async () => {
    const res = await POST(makeReq({ ...validBrand, orgType: "BRAND" }), undefined);
    expect(res.status).toBe(201);
    const { data } = createMock.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(data.role).toBe("BRAND");
    expect(data.orgType).toBe("BRAND");
  });

  it("creates a COMMUNITY when orgType is 'COMMUNITY' (role stays BRAND)", async () => {
    const res = await POST(makeReq({ ...validBrand, orgType: "COMMUNITY" }), undefined);
    expect(res.status).toBe(201);

    const { data } = createMock.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(data.role).toBe("BRAND");
    expect(data.orgType).toBe("COMMUNITY");

    const body = (await res.json()) as { orgType: string };
    expect(body.orgType).toBe("COMMUNITY");
  });

  it("rejects an unknown orgType with 400 and creates nothing", async () => {
    const res = await POST(makeReq({ ...validBrand, orgType: "ENTERPRISE" }), undefined);
    expect(res.status).toBe(400);
    expect(createMock).not.toHaveBeenCalled();
  });
});

describe("POST /api/admin/brands — validation & guards", () => {
  it("returns 400 when required fields are missing", async () => {
    const res = await POST(makeReq({ email: "x@y.com" }), undefined);
    expect(res.status).toBe(400);
    expect(createMock).not.toHaveBeenCalled();
  });

  it("returns 400 when password is shorter than 8 characters", async () => {
    const res = await POST(makeReq({ ...validBrand, password: "short" }), undefined);
    expect(res.status).toBe(400);
    expect(createMock).not.toHaveBeenCalled();
  });

  it("returns 409 when a user with the email already exists", async () => {
    findUniqueMock.mockResolvedValueOnce({ id: "existing" });
    const res = await POST(makeReq({ ...validBrand, orgType: "COMMUNITY" }), undefined);
    expect(res.status).toBe(409);
    expect(createMock).not.toHaveBeenCalled();
  });

  it("returns 403 when caller is not admin (delegates to requireAdmin)", async () => {
    const forbidden = new Response(JSON.stringify({ error: "Forbidden" }), {
      status: 403,
    });
    requireAdminMock.mockResolvedValueOnce({ userId: null, error: forbidden });
    const res = await POST(makeReq(validBrand), undefined);
    expect(res.status).toBe(403);
    expect(createMock).not.toHaveBeenCalled();
  });
});
