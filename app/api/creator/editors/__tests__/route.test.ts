import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ requireSession: () => mockRequireSession() }));

const mockFindUnique = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: { user: { findUnique: (...args: unknown[]) => mockFindUnique(...args) } },
}));

const mockGetRoster = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/creator-roster", () => ({
  getCreatorEditorRoster: (...args: unknown[]) => mockGetRoster(...args),
}));

const mockResolveSendClips = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/editing-access", () => ({
  resolveSendClipsAccess: (...args: unknown[]) => mockResolveSendClips(...args),
}));

// The route reads the day allowance as a NUMBER for the batch hand-off (see the
// `remainingPostsToday` comment on the route). It is a REAL `lib/plan` call
// with prisma reads of its own, and this file's prisma stub carries only
// `user.findUnique`, so it is stubbed here rather than left to crash on a plan
// it was never given. Its VALUE is not this file's subject.
const mockRemainingPostsToday = vi.hoisted(() => vi.fn());
vi.mock("@/lib/plan", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/plan")>()),
  remainingPostsToday: (...args: unknown[]) => mockRemainingPostsToday(...args),
}));

import { GET } from "../route";

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "c1", error: null });
  mockFindUnique.mockResolvedValue({ role: "CREATOR" });
  mockGetRoster.mockResolvedValue({ orgs: [] });
  mockRemainingPostsToday.mockResolvedValue({
    limit: 3,
    usedToday: 0,
    remaining: 3,
  });
  mockResolveSendClips.mockResolvedValue({
    allowed: false,
    hasAssignedEditor: false,
    editorName: null,
    label: "Upload clips to your editor",
  });
});

describe("GET /api/creator/editors", () => {
  it("403 for non-creator", async () => {
    mockFindUnique.mockResolvedValue({ role: "BRAND" });
    const res = await GET(new Request("http://localhost/api/creator/editors"));
    expect(res.status).toBe(403);
  });

  it("returns roster for creator", async () => {
    mockGetRoster.mockResolvedValue({
      orgs: [{ orgId: "org1", orgName: "Acme", preferredEditorUserId: null, editors: [] }],
    });
    const res = await GET(new Request("http://localhost/api/creator/editors?period=30d"));
    expect(res.status).toBe(200);
    expect(mockGetRoster).toHaveBeenCalledWith("c1", expect.objectContaining({ since: expect.any(Date) }));
    const body = await res.json();
    expect(body.sendClips).toEqual({
      allowed: false,
      hasAssignedEditor: false,
      editorName: null,
      label: "Upload clips to your editor",
    });
  });

  it("401 when unauthenticated", async () => {
    mockRequireSession.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await GET(new Request("http://localhost/api/creator/editors"));
    expect(res.status).toBe(401);
  });
});
