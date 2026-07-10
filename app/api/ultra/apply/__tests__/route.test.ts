import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

const mockRequireSession = vi.hoisted(() => vi.fn());
const mockEnqueue = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => ({ outboxId: "o1", deduped: false })));
const mockGetBlock = vi.hoisted(() => vi.fn(async (..._a: unknown[]): Promise<string | null> => null));
const mockPrisma = vi.hoisted(() => ({
  ultraApplication: {
    findUnique: vi.fn(),
    upsert: vi.fn(),
    updateMany: vi.fn(),
    create: vi.fn(),
  },
  vaAssignment: { findUnique: vi.fn() },
  user: { findUnique: vi.fn() },
  brandTeamMember: { findFirst: vi.fn() },
}));

vi.mock("@/lib/session", () => ({ requireSession: () => mockRequireSession() }));
vi.mock("@/lib/email/outbox", () => ({ enqueueEmail: (...a: unknown[]) => mockEnqueue(...a) }));
vi.mock("@/lib/ultra/apply-eligibility", () => ({
  getUltraApplyBlockReason: (...a: unknown[]) => mockGetBlock(...a),
  ultraApplyBlockMessage: (r: string) => `blocked:${r}`,
}));
vi.mock("@/lib/ultra/lead-qualification", () => ({
  persistUltraLead: vi.fn(async () => ({ qualified: true, waitlisted: true, campaignCount: 2 })),
  formatUltraApplicationNotes: vi.fn(() => "notes"),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET, POST } from "../route";

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({
    userId: "u1",
    session: { user: { role: "CREATOR", email: "c@test.com" } },
    error: null,
  });
});

describe("GET /api/ultra/apply", () => {
  it("returns NONE when no application and not ULTRA", async () => {
    mockPrisma.ultraApplication.findUnique.mockResolvedValue(null);
    mockPrisma.user.findUnique.mockResolvedValue({ plan: "MAX", name: "Alex" });
    mockPrisma.vaAssignment.findUnique.mockResolvedValue(null);
    const res = await GET();
    const data = await res.json();
    expect(data.status).toBe("NONE");
  });

  it("returns APPROVED and assigned VA when plan is ULTRA", async () => {
    mockPrisma.ultraApplication.findUnique.mockResolvedValue(null);
    mockPrisma.user.findUnique.mockResolvedValue({ plan: "ULTRA", name: "Alex" });
    mockPrisma.vaAssignment.findUnique.mockResolvedValue({
      va: { name: "Sam", email: "va@test.com", image: null },
    });
    const res = await GET();
    const data = await res.json();
    expect(data.status).toBe("APPROVED");
    expect(data.assignedVa?.email).toBe("va@test.com");
  });
});

describe("POST /api/ultra/apply", () => {
  function applyReq() {
    return new NextRequest("http://localhost/api/ultra/apply", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ monthlyRevenue: 8000, deals: 3, videosPerDay: 6 }),
    });
  }

  it("rejects blocked roles", async () => {
    mockGetBlock.mockResolvedValueOnce("brand");
    const res = await POST(new NextRequest("http://localhost/api/ultra/apply", { method: "POST", body: "{}" }));
    expect(res.status).toBe(403);
  });

  it("creates a brand-new application (no row yet) and enqueues the received email", async () => {
    mockPrisma.ultraApplication.findUnique.mockResolvedValue(null);
    mockPrisma.user.findUnique.mockResolvedValue({ plan: "MAX", name: "Alex", email: "c@test.com" });
    mockPrisma.ultraApplication.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.ultraApplication.create.mockResolvedValue({
      id: "a1",
      status: "WAITLISTED",
      appliedAt: new Date(),
      notes: "notes",
    });

    const res = await POST(applyReq());

    expect(res.status).toBe(200);
    // A blind upsert is never used — the conditional write path creates the row.
    expect(mockPrisma.ultraApplication.upsert).not.toHaveBeenCalled();
    expect(mockPrisma.ultraApplication.create).toHaveBeenCalledTimes(1);
    expect(mockEnqueue).toHaveBeenCalledTimes(1);
    expect((mockEnqueue.mock.calls[0][0] as { messageKey: string }).messageKey).toBe("ultra-application-received:u1");
  });

  it("S8: an admin approve committed mid-flight → 409, NEVER resurrects the row", async () => {
    // Guard reads see a still-WAITLISTED row + non-ULTRA plan (pre-race). The
    // status-conditional updateMany then matches 0 rows because the admin flipped
    // the row to APPROVED (+ plan ULTRA) in between. The re-read sees the decided
    // state → 409, and the row is NEVER reset to WAITLISTED.
    mockPrisma.ultraApplication.findUnique
      .mockResolvedValueOnce({ status: "WAITLISTED" }) // guard read (pre-race)
      .mockResolvedValueOnce({
        id: "a1",
        status: "APPROVED",
        appliedAt: new Date(),
        notes: "n",
      }); // re-read (post-race)
    mockPrisma.user.findUnique
      .mockResolvedValueOnce({ plan: "MAX", name: "Alex", email: "c@test.com" }) // guard (pre-race)
      .mockResolvedValueOnce({ plan: "ULTRA" }); // re-read plan (post-race)
    mockPrisma.ultraApplication.updateMany.mockResolvedValue({ count: 0 });

    const res = await POST(applyReq());

    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/already decided/i);
    // The conditional write can only ever touch a REJECTED/WAITLISTED row — an
    // APPROVED row is never overwritten (no reset of reviewedAt/reviewedByAdminId).
    expect(mockPrisma.ultraApplication.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: "u1", status: { in: ["REJECTED", "WAITLISTED"] } },
      }),
    );
    expect(mockPrisma.ultraApplication.create).not.toHaveBeenCalled();
    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it("S8: a REJECTED application re-applies successfully (conditional update matches)", async () => {
    mockPrisma.ultraApplication.findUnique
      .mockResolvedValueOnce({ status: "REJECTED" }) // guard
      .mockResolvedValueOnce({
        id: "a1",
        status: "WAITLISTED",
        appliedAt: new Date(),
        notes: "notes",
      }); // re-read after update
    mockPrisma.user.findUnique.mockResolvedValue({ plan: "FREE", name: "Alex", email: "c@test.com" });
    mockPrisma.ultraApplication.updateMany.mockResolvedValue({ count: 1 });

    const res = await POST(applyReq());

    expect(res.status).toBe(200);
    // Matched an existing re-appliable row → updated, not created.
    expect(mockPrisma.ultraApplication.create).not.toHaveBeenCalled();
    expect(mockPrisma.ultraApplication.updateMany).toHaveBeenCalledTimes(1);
    expect(mockEnqueue).toHaveBeenCalledTimes(1);
  });

  it("S8: a concurrent double-apply loses the unique race (P2002 on create) → 409", async () => {
    mockPrisma.ultraApplication.findUnique.mockResolvedValue(null);
    mockPrisma.user.findUnique.mockResolvedValue({ plan: "FREE", name: "Alex", email: "c@test.com" });
    mockPrisma.ultraApplication.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.ultraApplication.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code: "P2002",
        clientVersion: "5.0.0",
      }),
    );

    const res = await POST(applyReq());

    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/already decided/i);
    expect(mockEnqueue).not.toHaveBeenCalled();
  });
});
