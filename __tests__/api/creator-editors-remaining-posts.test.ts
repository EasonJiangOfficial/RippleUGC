/**
 * GET /api/creator/editors — the `remainingPostsToday` sibling key.
 *
 * The batch hand-off gate (lib/planner/batch-handoff.ts) is fed by this one
 * payload, so the three things that can break it are all payload shape:
 * the key must be a SIBLING of `sendClips` (which stays `resolveSendClipsAccess`'s
 * verbatim answer), a quote of `0` must SURVIVE (it is falsy, and a dropped 0
 * reads as "uncapped" on the client), and the quote must be for the SESSION
 * creator, never for whoever the query string names.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const {
  requireSessionMock,
  userFindUniqueMock,
  rosterMock,
  sendClipsMock,
  remainingPostsTodayMock,
} = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  userFindUniqueMock: vi.fn(),
  rosterMock: vi.fn(),
  sendClipsMock: vi.fn(),
  remainingPostsTodayMock: vi.fn(),
}));

vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { user: { findUnique: (a: unknown) => userFindUniqueMock(a) } },
}));
vi.mock("@/lib/editor/creator-roster", () => ({
  getCreatorEditorRoster: (...a: unknown[]) => rosterMock(...a),
}));
vi.mock("@/lib/editor/editing-access", () => ({
  resolveSendClipsAccess: (...a: unknown[]) => sendClipsMock(...a),
}));
vi.mock("@/lib/plan", () => ({
  remainingPostsToday: (uid: string) => remainingPostsTodayMock(uid),
}));

import { GET } from "@/app/api/creator/editors/route";

const SEND_CLIPS = {
  allowed: true,
  hasAssignedEditor: true,
  editorName: "Maya",
  label: "Send clips to Maya",
  editors: [{ userId: "e1", name: "Maya", brandId: "b1" }],
  defaultEditorUserId: "e1",
};

function req(qs = "") {
  return new Request(`https://x.test/api/creator/editors${qs}`);
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: "u1", error: null });
  userFindUniqueMock.mockResolvedValue({
    role: "CREATOR",
    isCreatorEnabled: false,
    autoEditingEnabled: true,
  });
  rosterMock.mockResolvedValue({ editors: [] });
  sendClipsMock.mockResolvedValue(SEND_CLIPS);
  remainingPostsTodayMock.mockResolvedValue(2);
});

describe("GET /api/creator/editors — remainingPostsToday", () => {
  it("returns the quote as a SIBLING of sendClips, never inside it", async () => {
    const body = await (await GET(req())).json();
    expect(body.remainingPostsToday).toBe(2);
    // `sendClips` is resolveSendClipsAccess's verbatim payload and stays that way.
    expect(body.sendClips).toEqual(SEND_CLIPS);
    expect(body.sendClips).not.toHaveProperty("remainingPostsToday");
  });

  it("⛳ a quote of ZERO survives serialization — a dropped 0 reads as uncapped", async () => {
    remainingPostsTodayMock.mockResolvedValue(0);
    const body = await (await GET(req())).json();
    expect(Object.keys(body)).toContain("remainingPostsToday");
    expect(body.remainingPostsToday).toBe(0);
  });

  it("an uncapped plan sends null, which is not the same as an absent key", async () => {
    remainingPostsTodayMock.mockResolvedValue(null);
    const body = await (await GET(req())).json();
    expect(body.remainingPostsToday).toBeNull();
  });

  it("⛳ quotes the SESSION creator, ignoring any id the query string names", async () => {
    await GET(req("?userId=victim&brandId=b1"));
    expect(remainingPostsTodayMock).toHaveBeenCalledWith("u1");
    expect(remainingPostsTodayMock).toHaveBeenCalledTimes(1);
  });

  it("does not quote an unauthenticated caller", async () => {
    requireSessionMock.mockResolvedValue({
      userId: null,
      error: new Response("no", { status: 401 }),
    });
    const res = await GET(req());
    expect(res.status).toBe(401);
    expect(remainingPostsTodayMock).not.toHaveBeenCalled();
  });

  it("does not quote a non-creator-capable account", async () => {
    userFindUniqueMock.mockResolvedValue({
      role: "BRAND",
      isCreatorEnabled: false,
      autoEditingEnabled: true,
    });
    const res = await GET(req());
    expect(res.status).toBe(403);
    expect(remainingPostsTodayMock).not.toHaveBeenCalled();
  });

  it("does not quote a user row that no longer exists", async () => {
    userFindUniqueMock.mockResolvedValue(null);
    const res = await GET(req());
    expect(res.status).toBe(404);
    expect(remainingPostsTodayMock).not.toHaveBeenCalled();
  });

  it("the quote does not disturb the roster or the org-scoped gate", async () => {
    const body = await (await GET(req("?brandId=b1&period=7d"))).json();
    expect(sendClipsMock).toHaveBeenCalledWith("u1", "b1");
    expect(body.autoEditing).toEqual({ enabled: true });
    expect(body.editors).toEqual([]);
  });
});
