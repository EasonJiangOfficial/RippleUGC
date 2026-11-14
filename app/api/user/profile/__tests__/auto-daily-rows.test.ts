/** /api/user/profile: Settings -> My planner template rows (owner 2026-11-14). */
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
  PATCH(new NextRequest("http://localhost/api/user/profile", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }));

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "creator-1", error: null });
  mockPrisma.portfolio.findMany.mockResolvedValue([]);
});

describe("autoDailyRowsEnabled", () => {
  it.each([false, true])("PATCH accepts the switch alone, persists %s and echoes it", async (enabled) => {
    mockPrisma.user.update.mockResolvedValue({ id: "creator-1", autoDailyRowsEnabled: enabled });
    const response = await patch({ autoDailyRowsEnabled: enabled });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ autoDailyRowsEnabled: enabled });
    const arg = mockPrisma.user.update.mock.calls[0][0];
    expect(arg.where).toEqual({ id: "creator-1" });
    expect(arg.data).toEqual({ autoDailyRowsEnabled: enabled });
    expect(arg.select.autoDailyRowsEnabled).toBe(true);
  });

  it.each(["off", 0, null])("PATCH rejects a non-boolean %s", async (value) => {
    expect((await patch({ autoDailyRowsEnabled: value })).status).toBe(400);
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it("an unrelated PATCH leaves the switch untouched", async () => {
    mockPrisma.user.update.mockResolvedValue({ id: "creator-1", name: "Creator" });
    expect((await patch({ name: "Creator" })).status).toBe(200);
    expect(mockPrisma.user.update.mock.calls[0][0].data).toEqual({ name: "Creator" });
  });

  it.each([false, true])("GET serves the stored switch %s", async (enabled) => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: "creator-1", plan: "MAX", autoDailyRowsEnabled: enabled,
    });
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ autoDailyRowsEnabled: enabled });
    expect(mockPrisma.user.findUnique.mock.calls[0][0]).toMatchObject({
      where: { id: "creator-1" }, select: { autoDailyRowsEnabled: true },
    });
  });
});
