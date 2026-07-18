/**
 * Tests for GET /api/creator/dashboard-block-visibility — session-authed,
 * self-scoped (no id param, so a caller can only ever read their OWN
 * resolved visibility).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

const mockGetVisibility = vi.hoisted(() => vi.fn());
vi.mock("@/lib/creator/dashboard-block-visibility", () => ({
  getDashboardBlockVisibility: (id: string) => mockGetVisibility(id),
}));

import { GET } from "@/app/api/creator/dashboard-block-visibility/route";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/creator/dashboard-block-visibility", () => {
  it("returns the resolved visibility for the session user", async () => {
    mockRequireSession.mockResolvedValue({ userId: "creator-1", error: null });
    mockGetVisibility.mockResolvedValue({ roadmap: true, todos: false });

    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ roadmap: true, todos: false });
    expect(mockGetVisibility).toHaveBeenCalledWith("creator-1");
  });

  it("returns the guard's error for an unauthenticated caller; the resolver is never called", async () => {
    const unauthorized = new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
    });
    mockRequireSession.mockResolvedValue({ userId: null, error: unauthorized });

    const res = await GET();
    expect(res).toBe(unauthorized);
    expect(mockGetVisibility).not.toHaveBeenCalled();
  });

  it("is self-scoped — resolves from the session's own userId, never a client-supplied id (no such param exists)", async () => {
    mockRequireSession.mockResolvedValue({ userId: "creator-42", error: null });
    mockGetVisibility.mockResolvedValue({ roadmap: false, todos: false });

    await GET();
    expect(mockGetVisibility).toHaveBeenCalledWith("creator-42");
    expect(mockGetVisibility).not.toHaveBeenCalledWith(expect.stringContaining("victim"));
  });
});
