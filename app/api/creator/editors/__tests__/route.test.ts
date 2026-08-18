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

import { GET } from "../route";

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "c1", error: null });
  mockFindUnique.mockResolvedValue({ role: "CREATOR" });
  mockGetRoster.mockResolvedValue({ orgs: [] });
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
