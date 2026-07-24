/**
 * Tests for POST /api/brand/pay-cycles/[id]/cancel (escrow epic, U3 round 2,
 * M13/M20/L3). Mirrors the close route's test structure/guards.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.fn();
const mockGuardImpersonation = vi.fn();
const mockBlockIfCommunityOrg = vi.fn();
const mockPayCycleFindUnique = vi.fn();
const mockCancelHeldPayCycle = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardImpersonation(),
}));

vi.mock("@/lib/community", () => ({
  blockIfCommunityOrg: (...args: unknown[]) => mockBlockIfCommunityOrg(...args),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    payCycle: {
      findUnique: (...args: unknown[]) => mockPayCycleFindUnique(...args),
    },
  },
}));

vi.mock("@/lib/pay-cycle-service", () => {
  class PayCycleNotHeldError extends Error {
    constructor(payCycleId: string, actualStatus: string) {
      super(`Pay cycle ${payCycleId} is ${actualStatus}, not HELD`);
      this.name = "PayCycleNotHeldError";
    }
  }
  return {
    cancelHeldPayCycle: (...args: unknown[]) => mockCancelHeldPayCycle(...args),
    PayCycleNotHeldError,
  };
});

import { POST } from "../route";

function makeRequest() {
  return new NextRequest("http://localhost/api/brand/pay-cycles/pc-1/cancel", {
    method: "POST",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "brand-1", error: null });
  mockGuardImpersonation.mockResolvedValue(null);
  mockBlockIfCommunityOrg.mockResolvedValue(null);
  mockPayCycleFindUnique.mockResolvedValue({
    brandId: "brand-1",
    status: "HELD",
  });
  mockCancelHeldPayCycle.mockResolvedValue({ id: "pc-1", status: "CANCELLED" });
});

describe("POST /api/brand/pay-cycles/[id]/cancel", () => {
  it("cancels a HELD cycle and returns its new status", async () => {
    const res = await POST(makeRequest(), { params: Promise.resolve({ id: "pc-1" }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ cancelled: true, status: "CANCELLED" });
    expect(mockCancelHeldPayCycle).toHaveBeenCalledWith("pc-1");
  });

  it("404s when the cycle does not exist", async () => {
    mockPayCycleFindUnique.mockResolvedValue(null);
    const res = await POST(makeRequest(), { params: Promise.resolve({ id: "pc-1" }) });
    expect(res.status).toBe(404);
    expect(mockCancelHeldPayCycle).not.toHaveBeenCalled();
  });

  it("403s when the cycle belongs to a different brand", async () => {
    mockPayCycleFindUnique.mockResolvedValue({ brandId: "someone-else", status: "HELD" });
    const res = await POST(makeRequest(), { params: Promise.resolve({ id: "pc-1" }) });
    expect(res.status).toBe(403);
    expect(mockCancelHeldPayCycle).not.toHaveBeenCalled();
  });

  it("400s (pre-flight) when the cycle is not HELD", async () => {
    mockPayCycleFindUnique.mockResolvedValue({ brandId: "brand-1", status: "OPEN" });
    const res = await POST(makeRequest(), { params: Promise.resolve({ id: "pc-1" }) });
    expect(res.status).toBe(400);
    expect(mockCancelHeldPayCycle).not.toHaveBeenCalled();
  });

  it("400s when the service layer races to PayCycleNotHeldError (post-preflight)", async () => {
    const { PayCycleNotHeldError } = await import("@/lib/pay-cycle-service");
    mockCancelHeldPayCycle.mockRejectedValue(
      new PayCycleNotHeldError("pc-1", "CLOSED"),
    );
    const res = await POST(makeRequest(), { params: Promise.resolve({ id: "pc-1" }) });
    expect(res.status).toBe(400);
  });

  it("blocks admin act-as (guardAdminImpersonation)", async () => {
    const blocked = new Response("blocked", { status: 403 });
    mockGuardImpersonation.mockResolvedValue(blocked);
    const res = await POST(makeRequest(), { params: Promise.resolve({ id: "pc-1" }) });
    expect(res).toBe(blocked);
    expect(mockCancelHeldPayCycle).not.toHaveBeenCalled();
  });

  it("blocks COMMUNITY orgs", async () => {
    const blocked = new Response("blocked", { status: 403 });
    mockBlockIfCommunityOrg.mockResolvedValue(blocked);
    const res = await POST(makeRequest(), { params: Promise.resolve({ id: "pc-1" }) });
    expect(res).toBe(blocked);
    expect(mockCancelHeldPayCycle).not.toHaveBeenCalled();
  });
});
