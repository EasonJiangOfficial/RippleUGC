import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const resolveActingUserIdMock = vi.fn();
const listUserRefreshTagsMock = vi.fn();
const findUniqueMock = vi.fn();
const createMock = vi.fn();
const requireAdminMock = vi.fn();

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => resolveActingUserIdMock(),
  // Self-session CRUD tests: no impersonation cookie present, so the GET reads
  // the real tag list (the readOnly cookie-presence branch is exercised in
  // app/api/refresh/tags/__tests__/impersonation-scope.test.ts).
  impersonationCookiePresent: () => Promise.resolve(false),
}));

// Admin-only route (FIX 5 — the user-side tag UI was removed). This suite is
// about the CRUD behavior behind that gate, so default to an authenticated
// admin passing through.
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: () => requireAdminMock(),
}));

vi.mock("@/lib/refresh/tag-queries", () => ({
  listUserRefreshTags: (userId: string) => listUserRefreshTagsMock(userId),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    refreshTag: {
      findUnique: (...args: unknown[]) => findUniqueMock(...args),
      create: (...args: unknown[]) => createMock(...args),
    },
  },
}));

import { GET, POST } from "@/app/api/refresh/tags/route";

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin-1", error: null });
  resolveActingUserIdMock.mockResolvedValue({ actingUserId: "user-1", error: null });
  listUserRefreshTagsMock.mockResolvedValue([
    { id: "tag-1", name: "Competitors", color: null, sortOrder: 0 },
  ]);
  findUniqueMock.mockResolvedValue(null);
  createMock.mockResolvedValue({
    id: "tag-2",
    name: "Fitness",
    color: "#3B82F6",
    sortOrder: 0,
  });
});

describe("GET /api/refresh/tags", () => {
  it("returns 401 when unauthenticated", async () => {
    resolveActingUserIdMock.mockResolvedValueOnce({
      actingUserId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await GET();
    expect(res.status).toBe(401);
  });

  it("lists tags for the acting user", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.tags).toHaveLength(1);
    expect(listUserRefreshTagsMock).toHaveBeenCalledWith("user-1");
  });
});

describe("POST /api/refresh/tags", () => {
  it("rejects invalid color", async () => {
    const req = new NextRequest("http://localhost/api/refresh/tags", {
      method: "POST",
      body: JSON.stringify({ name: "Bad", color: "not-hex" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  it("returns 409 on duplicate name", async () => {
    findUniqueMock.mockResolvedValueOnce({ id: "existing" });
    const req = new NextRequest("http://localhost/api/refresh/tags", {
      method: "POST",
      body: JSON.stringify({ name: "Competitors" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(409);
  });

  it("creates a tag", async () => {
    const req = new NextRequest("http://localhost/api/refresh/tags", {
      method: "POST",
      body: JSON.stringify({ name: "Fitness", color: "#3B82F6" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.tag.name).toBe("Fitness");
  });
});
