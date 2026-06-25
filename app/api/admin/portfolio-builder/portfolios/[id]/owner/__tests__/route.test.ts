/**
 * Admin portfolio owner route — admin gate, PUT (link to an account by email,
 * admin override that does NOT require an email match) and DELETE (unlink).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireAdmin = vi.fn();
const mockPortfolioFindUnique = vi.fn();
const mockPortfolioUpdate = vi.fn();
const mockUserFindFirst = vi.fn();

vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: () => mockRequireAdmin(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    portfolio: {
      findUnique: (a: unknown) => mockPortfolioFindUnique(a),
      update: (a: unknown) => mockPortfolioUpdate(a),
    },
    user: { findFirst: (a: unknown) => mockUserFindFirst(a) },
  },
}));

import {
  PUT,
  DELETE,
} from "@/app/api/admin/portfolio-builder/portfolios/[id]/owner/route";

const params = (id: string) => ({ params: Promise.resolve({ id }) });

const putReq = (body: unknown) =>
  new NextRequest("https://app/x", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const delReq = () =>
  new NextRequest("https://app/x", { method: "DELETE" });

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireAdmin.mockResolvedValue({ userId: "admin", error: null });
  mockPortfolioFindUnique.mockResolvedValue({ id: "p1", status: "LIVE_TRIAL" });
  mockPortfolioUpdate.mockResolvedValue({ id: "p1" });
  mockUserFindFirst.mockResolvedValue({
    id: "u1",
    email: "owner@real.com",
    name: "Acme Creator",
  });
});

describe("admin owner route — auth gate", () => {
  it("PUT returns the admin auth error without touching the db", async () => {
    mockRequireAdmin.mockResolvedValue({
      error: NextResponse.json({ error: "Admin only" }, { status: 403 }),
    });
    const res = await PUT(putReq({ email: "owner@real.com" }), params("p1"));
    expect(res.status).toBe(403);
    expect(mockPortfolioFindUnique).not.toHaveBeenCalled();
    expect(mockPortfolioUpdate).not.toHaveBeenCalled();
  });

  it("DELETE returns the admin auth error without touching the db", async () => {
    mockRequireAdmin.mockResolvedValue({
      error: NextResponse.json({ error: "Admin only" }, { status: 403 }),
    });
    const res = await DELETE(delReq(), params("p1"));
    expect(res.status).toBe(403);
    expect(mockPortfolioUpdate).not.toHaveBeenCalled();
  });
});

describe("PUT /api/admin/.../owner — link", () => {
  it("400s an invalid email", async () => {
    const res = await PUT(putReq({ email: "not-an-email" }), params("p1"));
    expect(res.status).toBe(400);
    expect(mockPortfolioUpdate).not.toHaveBeenCalled();
  });

  it("400s a missing body", async () => {
    expect((await PUT(putReq(null), params("p1"))).status).toBe(400);
  });

  it("404s a missing portfolio", async () => {
    mockPortfolioFindUnique.mockResolvedValue(null);
    const res = await PUT(putReq({ email: "owner@real.com" }), params("p1"));
    expect(res.status).toBe(404);
    expect(mockUserFindFirst).not.toHaveBeenCalled();
  });

  it("404s a DELETED portfolio", async () => {
    mockPortfolioFindUnique.mockResolvedValue({ id: "p1", status: "DELETED" });
    const res = await PUT(putReq({ email: "owner@real.com" }), params("p1"));
    expect(res.status).toBe(404);
    expect(mockUserFindFirst).not.toHaveBeenCalled();
  });

  it("409s when the owner already has a listed portfolio (P2002)", async () => {
    mockPortfolioUpdate.mockRejectedValue(
      Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
    );
    const res = await PUT(putReq({ email: "owner@real.com" }), params("p1"));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/listed marketplace portfolio/i);
  });

  it("404s when no account has that email", async () => {
    mockUserFindFirst.mockResolvedValue(null);
    const res = await PUT(putReq({ email: "ghost@nope.com" }), params("p1"));
    expect(res.status).toBe(404);
    expect(mockPortfolioUpdate).not.toHaveBeenCalled();
  });

  it("links the portfolio to the user and returns the owner", async () => {
    const res = await PUT(putReq({ email: "owner@real.com" }), params("p1"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      owner: { id: "u1", email: "owner@real.com", name: "Acme Creator" },
    });
    expect(mockPortfolioUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "p1" },
        data: { userId: "u1" },
      }),
    );
  });

  it("looks up the account case-insensitively (admin override, no email match)", async () => {
    await PUT(putReq({ email: "OWNER@Real.com" }), params("p1"));
    expect(mockUserFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { email: { equals: "OWNER@Real.com", mode: "insensitive" } },
      }),
    );
  });
});

describe("DELETE /api/admin/.../owner — unlink", () => {
  it("404s a missing portfolio", async () => {
    mockPortfolioFindUnique.mockResolvedValue(null);
    expect((await DELETE(delReq(), params("p1"))).status).toBe(404);
    expect(mockPortfolioUpdate).not.toHaveBeenCalled();
  });

  it("404s a DELETED portfolio", async () => {
    mockPortfolioFindUnique.mockResolvedValue({ id: "p1", status: "DELETED" });
    expect((await DELETE(delReq(), params("p1"))).status).toBe(404);
    expect(mockPortfolioUpdate).not.toHaveBeenCalled();
  });

  it("clears userId and returns owner:null", async () => {
    const res = await DELETE(delReq(), params("p1"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ owner: null });
    expect(mockPortfolioUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "p1" },
        data: { userId: null },
      }),
    );
  });
});
