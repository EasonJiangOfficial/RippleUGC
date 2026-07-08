import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => requireAdminMock(...a),
}));

const brandTeamFindManyMock = vi.hoisted(() => vi.fn());
const userFindManyMock = vi.hoisted(() => vi.fn());
const vaFindManyMock = vi.hoisted(() => vi.fn());
const vaFindUniqueMock = vi.hoisted(() => vi.fn());
const vaCountMock = vi.hoisted(() => vi.fn());
const vaCreateMock = vi.hoisted(() => vi.fn());
const vaDeleteMock = vi.hoisted(() => vi.fn());
const transactionMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    brandTeamMember: { findMany: (...a: unknown[]) => brandTeamFindManyMock(...a) },
    user: { findMany: (...a: unknown[]) => userFindManyMock(...a) },
    vaAssignment: {
      findMany: (...a: unknown[]) => vaFindManyMock(...a),
      findUnique: (...a: unknown[]) => vaFindUniqueMock(...a),
      count: (...a: unknown[]) => vaCountMock(...a),
      create: (...a: unknown[]) => vaCreateMock(...a),
      delete: (...a: unknown[]) => vaDeleteMock(...a),
    },
    $transaction: (...a: unknown[]) => transactionMock(...a),
  },
}));

import { GET, POST, DELETE } from "../route";

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin-1", error: null });
  brandTeamFindManyMock.mockResolvedValue([]);
  userFindManyMock.mockResolvedValue([]);
  vaFindManyMock.mockResolvedValue([]);
});

describe("GET /api/admin/ultra/va-assignments", () => {
  it("returns vas, creators, and maxPerVa", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.maxPerVa).toBe(3);
  });
});

describe("POST /api/admin/ultra/va-assignments", () => {
  it("creates assignment in serializable tx when under cap", async () => {
    transactionMock.mockImplementation(async (fn, _opts) => {
      const tx = {
        brandTeamMember: {
          findFirst: vi.fn().mockResolvedValue({ id: "seat-1" }),
        },
        user: {
          findUnique: vi.fn().mockResolvedValue({
            id: "creator-1",
            plan: "ULTRA",
            role: "CREATOR",
          }),
        },
        vaAssignment: {
          findUnique: vi.fn().mockResolvedValue(null),
          count: vi.fn().mockResolvedValue(1),
          // Capacity guard (Inc 5) reads the VA's roster inside the tx.
          findMany: vi.fn().mockResolvedValue([{ creatorUserId: "creator-1" }]),
          create: vaCreateMock,
        },
        // A REAL shift profile is now required to assign — a tiny roster fits
        // the 09:00–17:00 shift easily.
        vaProfile: {
          findUnique: vi.fn().mockResolvedValue({
            id: "prof-1",
            timezone: "America/Los_Angeles",
            workingHours: { start: "09:00", end: "17:00" },
          }),
        },
        campaign: {
          findMany: vi.fn().mockResolvedValue([
            { id: "camp-1", userId: "creator-1", dailyVideos: 2, postIntervalMin: 120 },
          ]),
        },
      };
      await fn(tx);
    });

    const req = new NextRequest("http://localhost/api/admin/ultra/va-assignments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ vaUserId: "va-1", creatorUserId: "creator-1" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(vaCreateMock).toHaveBeenCalled();
  });

  it("rejects (409) and does NOT create when the VA has no VaProfile", async () => {
    const profileFindUnique = vi.fn().mockResolvedValue(null);
    transactionMock.mockImplementation(async (fn, _opts) => {
      const tx = {
        brandTeamMember: { findFirst: vi.fn().mockResolvedValue({ id: "seat-1" }) },
        user: {
          findUnique: vi.fn().mockResolvedValue({
            id: "creator-1",
            plan: "ULTRA",
            role: "CREATOR",
          }),
        },
        vaAssignment: {
          findUnique: vi.fn().mockResolvedValue(null),
          count: vi.fn().mockResolvedValue(1),
          findMany: vi.fn().mockResolvedValue([{ creatorUserId: "creator-1" }]),
          create: vaCreateMock,
        },
        // No VaProfile row: dispatch would throw + hold every post for this VA,
        // so the assignment must be rejected rather than accepted on defaults.
        vaProfile: { findUnique: profileFindUnique },
        campaign: { findMany: vi.fn().mockResolvedValue([]) },
      };
      await fn(tx);
    });

    const req = new NextRequest("http://localhost/api/admin/ultra/va-assignments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ vaUserId: "va-1", creatorUserId: "creator-1" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(409);
    expect(vaCreateMock).not.toHaveBeenCalled();
    expect(profileFindUnique).toHaveBeenCalled();
    const body = await res.json();
    expect(body.error).toContain("Set this VA's shift");
  });

  it("rejects (409) and does NOT create when the roster over-fills the shift", async () => {
    transactionMock.mockImplementation(async (fn, _opts) => {
      const tx = {
        brandTeamMember: { findFirst: vi.fn().mockResolvedValue({ id: "seat-1" }) },
        user: {
          findUnique: vi.fn().mockResolvedValue({
            id: "creator-1",
            plan: "ULTRA",
            role: "CREATOR",
          }),
        },
        vaAssignment: {
          findUnique: vi.fn().mockResolvedValue(null),
          count: vi.fn().mockResolvedValue(1),
          findMany: vi.fn().mockResolvedValue([{ creatorUserId: "creator-1" }]),
          create: vaCreateMock,
        },
        // Tiny 1-hour shift (60 usable min) can't absorb 40 videos × 15 = 600 min.
        vaProfile: {
          findUnique: vi.fn().mockResolvedValue({
            timezone: "America/Los_Angeles",
            workingHours: { start: "09:00", end: "10:00" },
          }),
        },
        campaign: {
          findMany: vi.fn().mockResolvedValue([
            { id: "camp-1", userId: "creator-1", dailyVideos: 40, postIntervalMin: 120 },
          ]),
        },
      };
      // The route's AssignError propagates out of the tx callback.
      await fn(tx);
    });

    const req = new NextRequest("http://localhost/api/admin/ultra/va-assignments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ vaUserId: "va-1", creatorUserId: "creator-1" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(409);
    expect(vaCreateMock).not.toHaveBeenCalled();
    const body = await res.json();
    expect(body.error).toContain("over shift capacity");
  });
});

describe("DELETE /api/admin/ultra/va-assignments", () => {
  it("deletes assignment by creatorUserId", async () => {
    vaFindUniqueMock.mockResolvedValue({ id: "assign-1" });
    const req = new NextRequest("http://localhost/api/admin/ultra/va-assignments", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ creatorUserId: "creator-1" }),
    });
    const res = await DELETE(req);
    expect(res.status).toBe(200);
    expect(vaDeleteMock).toHaveBeenCalledWith({ where: { id: "assign-1" } });
  });
});
