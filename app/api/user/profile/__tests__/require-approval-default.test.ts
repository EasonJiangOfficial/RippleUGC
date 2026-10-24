/** /api/user/profile: Settings -> "Require approval by default" (owner 2026-10-23). */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ requireSession: () => mockRequireSession() }));

const mockPrisma = vi.hoisted(() => ({
  user: { update: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
  portfolio: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET, PATCH } from "@/app/api/user/profile/route";

const patch = (body: unknown) =>
  PATCH(
    new NextRequest("http://localhost/api/user/profile", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "creator-1", error: null });
  mockPrisma.portfolio.findMany.mockResolvedValue([]);
  mockPrisma.user.update.mockResolvedValue({ id: "creator-1" });
});

describe("requireApprovalByDefault", () => {
  it("PATCH writes the switch and echoes it", async () => {
    expect((await patch({ requireApprovalByDefault: true })).status).toBe(200);
    const arg = mockPrisma.user.update.mock.calls[0][0];
    expect(arg.data).toEqual({ requireApprovalByDefault: true });
    expect(arg.select.requireApprovalByDefault).toBe(true);
  });

  it("PATCH rejects a non-boolean", async () => {
    expect((await patch({ requireApprovalByDefault: "on" })).status).toBe(400);
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it("GET serves the column so Settings can draw the switch", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);
    await GET();
    expect(mockPrisma.user.findUnique.mock.calls[0][0].select.requireApprovalByDefault).toBe(true);
  });
});
