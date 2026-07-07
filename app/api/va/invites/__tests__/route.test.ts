import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.hoisted(() => vi.fn());
const mockEnqueue = vi.hoisted(() => vi.fn(async () => ({ outboxId: "o1", deduped: false })));
const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  vaInvite: { create: vi.fn(), findMany: vi.fn() },
  vaAssignment: { findUnique: vi.fn() },
}));

vi.mock("@/lib/session", () => ({ requireSession: () => mockRequireSession() }));
vi.mock("@/lib/email/outbox", () => ({ enqueueEmail: (...a: unknown[]) => mockEnqueue(...a) }));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { POST } from "../route";

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({
    userId: "creator-1",
    session: { user: { role: "CREATOR" } },
    error: null,
  });
  mockPrisma.user.findUnique.mockResolvedValue({ plan: "ULTRA", name: "Creator", email: "c@test.com" });
});

describe("POST /api/va/invites", () => {
  it("rejects non-ULTRA creators", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ plan: "MAX", name: "Creator", email: "c@test.com" });
    const res = await POST(new NextRequest("http://localhost/api/va/invites", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "va@test.com" }),
    }));
    expect(res.status).toBe(403);
  });

  it("creates invite and enqueues email", async () => {
    mockPrisma.vaAssignment.findUnique.mockResolvedValue(null);
    mockPrisma.vaInvite.create.mockResolvedValue({
      id: "inv1",
      token: "tok",
      vaEmail: "va@test.com",
      expiresAt: new Date("2026-07-13"),
    });
    const res = await POST(new NextRequest("http://localhost/api/va/invites", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "va@test.com" }),
    }));
    expect(res.status).toBe(200);
    expect(mockEnqueue.mock.calls[0][0].messageKey).toBe("va-invite:inv1");
  });
});
