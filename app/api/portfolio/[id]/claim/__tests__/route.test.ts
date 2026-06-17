/**
 * Portfolio claim route — session-required, account-email-match (not a
 * client value), idempotent, and guards against claiming someone else's.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockSession = vi.fn();
const mockPortfolioFind = vi.fn();
const mockUserFind = vi.fn();
const mockPortfolioUpdate = vi.fn();

vi.mock("next-auth", () => ({
  getServerSession: () => mockSession(),
}));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    portfolio: {
      findUnique: (...a: unknown[]) => mockPortfolioFind(...a),
      update: (...a: unknown[]) => mockPortfolioUpdate(...a),
    },
    user: { findUnique: (...a: unknown[]) => mockUserFind(...a) },
  },
}));

import { POST } from "@/app/api/portfolio/[id]/claim/route";

const params = (id: string) => ({ params: Promise.resolve({ id }) });
const req = () => new NextRequest("https://app/x", { method: "POST" });

beforeEach(() => {
  vi.clearAllMocks();
  mockSession.mockResolvedValue({ user: { id: "u1" } });
  mockPortfolioFind.mockResolvedValue({
    id: "p1",
    email: "Owner@Real.com",
    status: "PAID",
    userId: null,
    slug: "acme",
  });
  mockUserFind.mockResolvedValue({ email: "owner@real.com" });
  mockPortfolioUpdate.mockResolvedValue({});
});

describe("POST /api/portfolio/[id]/claim", () => {
  it("401s without a session", async () => {
    mockSession.mockResolvedValue(null);
    const res = await POST(req(), params("p1"));
    expect(res.status).toBe(401);
    expect(mockPortfolioUpdate).not.toHaveBeenCalled();
  });

  it("404s a missing or deleted portfolio", async () => {
    mockPortfolioFind.mockResolvedValue(null);
    expect((await POST(req(), params("p1"))).status).toBe(404);
    mockPortfolioFind.mockResolvedValue({ id: "p1", email: "x", status: "DELETED", userId: null });
    expect((await POST(req(), params("p1"))).status).toBe(404);
  });

  it("403s when the account has no email", async () => {
    mockUserFind.mockResolvedValue({ email: null });
    const res = await POST(req(), params("p1"));
    expect(res.status).toBe(403);
    expect(mockPortfolioUpdate).not.toHaveBeenCalled();
  });

  it("403s when the account email does not match the portfolio email", async () => {
    mockUserFind.mockResolvedValue({ email: "someone@else.com" });
    const res = await POST(req(), params("p1"));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/different email/i);
    expect(mockPortfolioUpdate).not.toHaveBeenCalled();
  });

  it("claims on case-insensitive email match and sets userId", async () => {
    const res = await POST(req(), params("p1"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ claimed: true, slug: "acme" });
    expect(mockPortfolioUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "p1" }, data: { userId: "u1" } }),
    );
  });

  it("is idempotent when already owned by the caller (no second update)", async () => {
    mockPortfolioFind.mockResolvedValue({
      id: "p1", email: "owner@real.com", status: "PAID", userId: "u1", slug: "acme",
    });
    const res = await POST(req(), params("p1"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ claimed: true, alreadyOwned: true });
    expect(mockPortfolioUpdate).not.toHaveBeenCalled();
  });

  it("409s when already linked to a different account", async () => {
    mockPortfolioFind.mockResolvedValue({
      id: "p1", email: "owner@real.com", status: "PAID", userId: "someone-else", slug: "acme",
    });
    const res = await POST(req(), params("p1"));
    expect(res.status).toBe(409);
    expect(mockPortfolioUpdate).not.toHaveBeenCalled();
  });
});
