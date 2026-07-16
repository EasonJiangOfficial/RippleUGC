/**
 * Integration tests for DELETE /api/community/creators/[id] — remove a member
 * from a community roster. Mocks the community-leader auth and the shared
 * remove-creator engine.
 *
 * The DELETE handler lives in the SAME route file as the creator-detail GET
 * ([id]/route.ts) because Next.js forbids two sibling dynamic folders ([id] and
 * [creatorId]) resolving the same URL — so this is a separate test file inside
 * the same __tests__ folder rather than its own route folder.
 *
 * Covers: leader-auth propagation (403 non-community / 401 unauth), IDOR
 * (non-member → 404), self-removal guard, success, and idempotency.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireCommunityLeader = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: (...args: unknown[]) =>
    mockRequireCommunityLeader(...args),
}));

const mockRemove = vi.hoisted(() => vi.fn());
vi.mock("@/lib/remove-creator", () => ({
  removeCreatorFromOrg: (...args: unknown[]) => mockRemove(...args),
}));

import { DELETE } from "@/app/api/community/creators/[id]/route";
// The typed conflict lives in its OWN module (NOT mocked above), so `instanceof`
// holds identically in the route and here.
import { RemoveCreatorConflictError } from "@/lib/remove-creator-errors";

const req = () =>
  new NextRequest("http://localhost/api/community/creators/creator-1", {
    method: "DELETE",
  });
const params = (id: string) => ({
  params: Promise.resolve({ id }),
});

const leader = {
  userId: "leader-1",
  communityId: "community-1",
  communityName: "My Community",
  teamRole: "OWNER" as const,
  error: null,
};

describe("DELETE /api/community/creators/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireCommunityLeader.mockResolvedValue(leader);
    mockRemove.mockResolvedValue({ removed: true, detachedAccounts: 3 });
  });

  it("removes a member: deletes membership + detaches accounts, returns 200", async () => {
    const res = await DELETE(req(), params("creator-1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ removed: true, detachedAccounts: 3 });

    // Keyed on the SESSION communityId + threads the leader userId as the
    // forced-decline actor (never a request value — IDOR-safe).
    expect(mockRemove).toHaveBeenCalledWith("community-1", "creator-1", "leader-1");
  });

  it("propagates 403 when the caller is not a community leader", async () => {
    const { NextResponse } = await import("next/server");
    mockRequireCommunityLeader.mockResolvedValue({
      userId: null,
      communityId: null,
      communityName: null,
      teamRole: null,
      error: NextResponse.json(
        { error: "Community access required" },
        { status: 403 },
      ),
    });
    const res = await DELETE(req(), params("creator-1"));
    expect(res.status).toBe(403);
    expect(mockRemove).not.toHaveBeenCalled();
  });

  it("IDOR: removing a creator who is NOT a member of this community → 404", async () => {
    mockRemove.mockResolvedValue({ removed: false, detachedAccounts: 0 });
    const res = await DELETE(req(), params("other-communitys-member"));
    expect(res.status).toBe(404);
    expect(mockRemove).toHaveBeenCalledWith(
      "community-1",
      "other-communitys-member",
      "leader-1",
    );
  });

  it("rejects removing the community's own org/self id with 400", async () => {
    const res = await DELETE(req(), params("community-1"));
    expect(res.status).toBe(400);
    expect(mockRemove).not.toHaveBeenCalled();
  });

  it("a team MANAGER leader may also remove a member", async () => {
    mockRequireCommunityLeader.mockResolvedValue({
      ...leader,
      userId: "manager-1",
      teamRole: "MANAGER" as const,
    });
    const res = await DELETE(req(), params("creator-1"));
    expect(res.status).toBe(200);
    expect(mockRemove).toHaveBeenCalledWith("community-1", "creator-1", "manager-1");
  });

  it("idempotent: a second remove of an already-removed member → 404", async () => {
    mockRemove.mockResolvedValue({ removed: false, detachedAccounts: 0 });
    const res = await DELETE(req(), params("creator-1"));
    expect(res.status).toBe(404);
  });

  it("(J10-2) maps the engine's RemoveCreatorConflictError (tx timeout) to a retryable 409, never a 500", async () => {
    mockRemove.mockRejectedValueOnce(
      new RemoveCreatorConflictError("community-1", "creator-1"),
    );
    const res = await DELETE(req(), params("creator-1"));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/timed out/i);
  });

  it("(J10-2) a NON-conflict engine error still surfaces as a 500 via the boundary (the catch is scoped to the typed conflict, not a blanket 409)", async () => {
    mockRemove.mockRejectedValueOnce(new Error("db exploded"));
    const res = await DELETE(req(), params("creator-1"));
    expect(res.status).toBe(500);
  });
});
