import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.hoisted(() => vi.fn());
const mockEnqueue = vi.hoisted(() => vi.fn(async () => ({ outboxId: "o1", deduped: false })));
const mockGetBlock = vi.hoisted(() => vi.fn(async () => null));
const mockPrisma = vi.hoisted(() => ({
  ultraApplication: { findUnique: vi.fn(), upsert: vi.fn() },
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
  it("rejects blocked roles", async () => {
    mockGetBlock.mockResolvedValueOnce("brand");
    const res = await POST(new NextRequest("http://localhost/api/ultra/apply", { method: "POST", body: "{}" }));
    expect(res.status).toBe(403);
  });

  it("upserts application and enqueues received email", async () => {
    mockPrisma.ultraApplication.findUnique.mockResolvedValue(null);
    mockPrisma.user.findUnique.mockResolvedValue({ plan: "MAX", name: "Alex", email: "c@test.com" });
    mockPrisma.ultraApplication.upsert.mockResolvedValue({ id: "a1", status: "PENDING", appliedAt: new Date(), notes: null });
    const res = await POST(new NextRequest("http://localhost/api/ultra/apply", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ monthlyRevenue: 8000, deals: 3, videosPerDay: 6 }),
    }));
    expect(res.status).toBe(200);
    expect(mockEnqueue).toHaveBeenCalledTimes(1);
    expect(mockEnqueue.mock.calls[0][0].messageKey).toBe("ultra-application-received:u1");
  });
});
